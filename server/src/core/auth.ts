/**
 * Core sign-in: members, PINs, sessions, invites and PIN reset links, wall display links,
 * step-up for sensitive actions on a display, and the global access guard.
 * The rules are written up in "Sign-in, step-up and wall displays" in docs/ARCHITECTURE.md.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  AuthStatus,
  DeviceSession,
  DeviceTrust,
  DisplayDeviceConfig,
  JoinResult,
  DisplayInfo,
  DisplayLink,
  ID,
  Invite,
  Member,
  ModuleKey,
  PinResetLink,
  Role,
  Session,
  SessionRole,
  StepUpGrant,
} from '@homewick/shared';
import { CHANGE_OWNER_HEADER, SIGNED_IN_CHANGED } from '@homewick/shared';
import type { AuthContext, Migration } from './types.js';
import { badRequest, forbidden, httpError, isTimeZone, newId, notFound, nowIso, originOf, parse, secureCookie, TIME_ZONE_MESSAGE } from './util.js';
import { MODULE_KEYS, moduleForPath } from './modules.js';
import { demoGuide, demoPerson } from './demo-household.js';
import { cleanDisplayConfig, DEFAULT_DISPLAY_CONFIG, describeDevice, effectiveDisplay, recordDisplayAreas, scheduleIfEntitled, widensAreas, withAreas, type DisplayAccess } from './devices.js';
import { dayDates, readLayouts } from './layouts.js';
import { hashPin, pinMeetsRules, pinProblem, verifyPin } from './pins.js';
import { deviceKey, hereKey, personKey, PIN_RULES_DEVICE, PIN_RULES_HERE, PIN_RULES_PERSON, PinLimits, pinLimitMigrations } from './pin-limits.js';
import { approvingDevices, createDeviceStore, registerTrust, trustMigrations, unverifiedMigrated, type DeviceRow, type Trust, clientKey, DEVICE_COOKIE, LEGACY_DEVICE_COOKIE, LEGACY_REQUEST_COOKIE, REQUEST_COOKIE } from './trust.js';
import { isDemoDataDir, networkGuardActive } from './demo.js';
import { coordinateProblem } from './settings.js';

export { hashPin, isWeakPin, verifyPin } from './pins.js';

export const COOKIE = 'homewick_session';
/** The session cookie's name before 0.8.7: still accepted once, then replaced by COOKIE (nobody is signed out). */
export const LEGACY_COOKIE = 'hearth_session';
/** A phone or browser that has not been used for this long is signed out. */
export const SESSION_IDLE_DAYS = 60;
/** …and every sign-in ends after this long, used or not. */
export const SESSION_MAX_DAYS = 365;
/** Wall displays follow their display link; their cookie is renewed so the browser keeps it. */
const DISPLAY_COOKIE_DAYS = 395;
const INVITE_HOURS = 72;
/** A PIN reset link (made by an admin for someone else) lasts this long, once. */
export const RESET_HOURS = 24;
/**
 * A recovery link (made only on the server's command line, src/cli.ts) lasts this long, once. It also trusts
 * the device it is opened on, so it is kept short: whoever runs the command is about to open it.
 */
export const RECOVERY_MINUTES = 30;
/** A step-up token is good for one request within this long. */
export const STEP_UP_MS = 2 * 60_000;
export const STEP_UP_HEADER = 'x-homewick-step-up';
/** Sent by web apps from before 0.8.7 that are still open or cached. */
export const LEGACY_STEP_UP_HEADER = 'x-hearth-step-up';
/** Areas that are for grown-ups only, all of them (see "Privacy rules" in docs/ARCHITECTURE.md). */
const ADULT_AREAS: ReadonlySet<ModuleKey> = new Set<ModuleKey>(['money', 'vehicles', 'renewals']);
const DAY = 86_400_000;
/** Someone who has been a grown-up here this long counts as one who really was (see `roleHistory`). */
const SETTLED_GROWN_UP_MS = 7 * DAY;
/** Which role may do more. */
const RANK: Record<Role, number> = { child: 0, adult: 1, admin: 2 };

export const authMigrations: Migration[] = [
  {
    id: 'core-auth-001',
    sql: `
      CREATE TABLE members (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        avatar TEXT NOT NULL,
        role TEXT NOT NULL,
        birthday TEXT,
        pin_hash TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        display_link_id TEXT,
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE invites (
        code TEXT PRIMARY KEY,
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );
      CREATE TABLE display_links (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // Adds columns only: an invite's purpose (a PIN reset link is a kind of invite), each display's own
    // configuration ('{}' = household defaults), and the client address a session last came from.
    id: 'core-auth-002-devices',
    sql: `
      ALTER TABLE invites ADD COLUMN kind TEXT NOT NULL DEFAULT 'invite';
      ALTER TABLE display_links ADD COLUMN config TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE sessions ADD COLUMN ip TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS sessions_member ON sessions(member_id);
      CREATE INDEX IF NOT EXISTS sessions_display ON sessions(display_link_id);
    `,
  },
  ...trustMigrations,
  {
    // Adds columns only. A "someone new" invite remembers the role the admin chose for it (an older invite
    // without one makes a child, never a grown-up), and a device request made by joining with one remembers
    // the person that join made, so turning the request down removes them again.
    id: 'core-auth-004-invite-role',
    sql: `
      ALTER TABLE invites ADD COLUMN role TEXT;
      ALTER TABLE devices ADD COLUMN joined_member_id TEXT REFERENCES members(id) ON DELETE SET NULL;
    `,
  },
  ...pinLimitMigrations,
  {
    // Adds a column only: the admin who made an invite or PIN reset link (null where no admin is recorded, as for
    // links made on the server's command line). No foreign key: a restore copies open links back beside an older list
    // of people.
    id: 'core-auth-007-invite-maker',
    sql: `ALTER TABLE invites ADD COLUMN created_by TEXT;`,
  },
  {
    // Adds a column only: who set up a wall display, in words, once that admin has been removed.
    id: 'core-auth-009-set-up-by',
    sql: `ALTER TABLE devices ADD COLUMN set_up_by_name TEXT;`,
  },
  {
    // Adds a column only: when a grown-up was made a child. Null for anyone else, and cleared when they are a grown-up again.
    id: 'core-auth-010-former-grown-up',
    sql: `ALTER TABLE members ADD COLUMN was_grown_up_at TEXT;`,
  },
  {
    // A column and a table only. When a child was made a grown-up (null for anyone who was not a child here before
    // that), and the times each child now was a grown-up, for what they made themselves then ('' = from the start).
    id: 'core-auth-011-grown-up-times',
    sql: `
      ALTER TABLE members ADD COLUMN grown_up_since TEXT;
      CREATE TABLE member_grown_up_times (
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        since TEXT NOT NULL,
        until TEXT NOT NULL,
        PRIMARY KEY (member_id, since, until)
      );
    `,
  },
  {
    // How many wrong PINs a link has been given from a device nobody has approved. Adds a column only.
    id: 'core-auth-012-invite-misses',
    sql: `ALTER TABLE invites ADD COLUMN pin_misses INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Adds a column only: when this person first signed in, or chose or typed their PIN, as a grown-up.
    id: 'core-auth-013-used-as-grown-up',
    sql: `ALTER TABLE members ADD COLUMN used_as_grown_up_at TEXT;`,
  },
];

interface MemberRow {
  id: string;
  name: string;
  color: string;
  avatar: string;
  role: Role;
  birthday: string | null;
  pin_hash: string | null;
  /** 'legacy' = saved before today's PIN rules (not yet checked), 'ok' = meets them, 'weak' = must be replaced. */
  pin_status: 'legacy' | 'ok' | 'weak';
  /** A former grown-up (see `roleHistory`): since when. An admin sends them a reset link rather than setting their PIN. */
  was_grown_up_at: string | null;
  /** When a child was made a grown-up; null for anyone who was not a child here before being a grown-up. */
  grown_up_since: string | null;
  /** When they first signed in, or chose or typed their PIN, as a grown-up (also set for a former grown-up). */
  used_as_grown_up_at?: string | null;
  created_at: string;
}

interface SessionRow {
  id: string;
  token_hash: string;
  role: SessionRole;
  member_id: string | null;
  display_link_id: string | null;
  device_id: string | null;
  user_agent: string;
  ip: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

interface InviteRow {
  code: string;
  member_id: string | null;
  expires_at: string;
  used_at: string | null;
  /** `recovery` links come only from the server's command line: they also approve the device they are opened on. */
  kind: 'invite' | 'reset' | 'recovery';
  /** A "someone new" invite: the role the admin chose. Null on older invites, which make a child. */
  role: 'adult' | 'child' | null;
}

/**
 * THE rule for someone moving between grown-up and child, kept here for every area.
 *
 * A **former grown-up** is a child now who was a grown-up here for 7 days or more, or who signed in or set a PIN as
 * one, whatever they were before that. (Someone who was never a child here also counts if they have a PIN or a
 * sign-in of their own.) Only they keep a grown-up's own say: over their location, their PIN, their Home Assistant
 * match and their wishlist. A change by mistake that is put back within 7 days, with no sign-in as a grown-up, leaves
 * an ordinary child.
 *
 * What was made while a grown-up stays private either way (see `grownUpTimes`). Those times are kept apart from the
 * status: what someone made as a child before them stays readable to the parents, former grown-up or not.
 */
function roleHistory(row: MemberRow, role: Role, signedIn: () => boolean, fromStart: () => boolean, now: string): { wasGrownUpAt: string | null; grownUpSince: string | null; usedAsGrownUpAt: string | null; grownUp: { since: string; until: string } | null } {
  const was = row.role === 'child';
  const is = role === 'child';
  const used = row.used_as_grown_up_at ?? null;
  // Each time as a grown-up is noted on its own. One from the start ('') marks a former grown-up from then on.
  if (was && !is) return { wasGrownUpAt: null, grownUpSince: now, usedAsGrownUpAt: used, grownUp: null };
  if (!was && is) {
    const childFirst = row.grown_up_since;
    const former =
      fromStart() || used !== null || Date.parse(now) - Date.parse(childFirst ?? row.created_at) >= SETTLED_GROWN_UP_MS || (!childFirst && (Boolean(row.pin_hash) || signedIn()));
    const since = childFirst ?? (former ? '' : null);
    return { wasGrownUpAt: former ? now : null, grownUpSince: childFirst, usedAsGrownUpAt: former ? (used ?? now) : used, grownUp: since === null ? null : { since, until: now } };
  }
  return { wasGrownUpAt: is ? row.was_grown_up_at : null, grownUpSince: row.grown_up_since, usedAsGrownUpAt: used, grownUp: null };
}

/** The role a "someone new" invite gives: what the admin chose, else (an older invite) a child, never a grown-up. */
export const inviteRole = (inv: Pick<InviteRow, 'role'>): 'adult' | 'child' => (inv.role === 'adult' ? 'adult' : 'child');

const toMember = (r: MemberRow): Member => ({
  id: r.id,
  name: r.name,
  color: r.color,
  avatar: r.avatar,
  role: r.role,
  birthday: r.birthday,
  hasPin: Boolean(r.pin_hash),
  createdAt: r.created_at,
  ...(r.role === 'child' && r.was_grown_up_at && { wasGrownUp: true }),
});

export const MEMBER_COLORS = ['#D9603B', '#2F7F86', '#8A5CB8', '#C2912B', '#3E8E5A', '#C74B7A', '#4A6FC4', '#7A6A58'];
const AVATARS = ['🦊', '🐻', '🦉', '🐙', '🦁', '🐼', '🦄', '🐢'];

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/* ───────────────────────────── PIN rules (see pins.ts) ───────────────────────────── */

/** Digits only; the length and strength rules depend on the role (pins.ts). */
const pinSchema = z.string().regex(/^\d{1,12}$/, 'A PIN is numbers only, at most 12 digits');

/** Grown-ups (and, when the household asks, children) must have a PIN. */
function pinRequiredFor(app: FastifyInstance, role: Role): boolean {
  return role !== 'child' || app.settings.get().security?.childPinsRequired === true;
}

const birthdaysOf = (app: FastifyInstance): (string | null)[] =>
  (app.db.prepare('SELECT birthday FROM members WHERE birthday IS NOT NULL').all() as { birthday: string }[]).map((r) => r.birthday);

/** Throws unless the PIN is acceptable for someone with this role. */
function checkPinStrength(app: FastifyInstance, pin: string, role: Role): void {
  const problem = pinProblem(pin, role, birthdaysOf(app));
  if (problem) throw httpError(400, problem.code, problem.message);
}

/** What a grown-up's saved PIN means for today's rules ('ok' once it has been checked). */
const pinStatusFor = (app: FastifyInstance, pin: string, role: Role): MemberRow['pin_status'] => (pinMeetsRules(pin, role, birthdaysOf(app)) ? 'ok' : 'weak');

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const memberInput = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  avatar: z.string().min(1).max(16).optional(),
  role: z.enum(['admin', 'adult', 'child']).optional(),
  birthday: dateSchema.nullable().optional(),
  pin: pinSchema.nullable().optional(),
});

const CHILD_BIRTHDAY = 'Ask a family admin to change your birthday';

/**
 * A name as it reads on screen, for telling two apart: wide or styled forms of a letter, characters that show as
 * nothing, extra spaces and capitals do not count. Only for comparing: a name is saved as it was typed.
 */
const nameKey = (name: string): string =>
  name
    .normalize('NFKC')
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()
    .toLowerCase();

/* ───────────────────────────── Wrong-PIN limits ───────────────────────────── */

interface Bucket {
  fails: number;
  firstAt: number;
  lockUntil: number;
  /** How many times this has been locked recently; each lock lasts twice as long as the last. */
  level: number;
  lastAt: number;
}

/**
 * Counts wrong PINs per key. `limit` misses within `windowMs` lock the key for `baseLockMs`,
 * doubling with each further lock up to `maxLockMs`. A quiet day forgets the escalation.
 */
export class Limiter {
  private buckets = new Map<string, Bucket>();
  constructor(
    private limit: number,
    private windowMs: number,
    private baseLockMs: number,
    private maxLockMs: number,
    private now: () => number = Date.now,
  ) {}

  /** Milliseconds until the key may try again (0 = may try now). */
  lockedFor(key: string): number {
    const b = this.buckets.get(key);
    return b ? Math.max(0, b.lockUntil - this.now()) : 0;
  }

  /** Wrong tries left before the key is paused. */
  triesLeft(key: string): number {
    const b = this.buckets.get(key);
    const now = this.now();
    if (!b || now - b.lastAt > DAY || now - b.firstAt > this.windowMs) return this.limit;
    return Math.max(0, this.limit - b.fails);
  }

  /** Record a miss. Returns the lock length if this miss locked the key. */
  fail(key: string): number {
    const now = this.now();
    let b = this.buckets.get(key);
    if (b && now - b.lastAt > DAY) b = undefined;
    if (!b) b = { fails: 0, firstAt: now, lockUntil: 0, level: 0, lastAt: now };
    if (now - b.firstAt > this.windowMs) {
      b.fails = 0;
      b.firstAt = now;
    }
    b.fails += 1;
    b.lastAt = now;
    let locked = 0;
    if (b.fails >= this.limit) {
      locked = Math.min(this.baseLockMs * 2 ** b.level, this.maxLockMs);
      b.lockUntil = now + locked;
      b.level += 1;
      b.fails = 0;
      b.firstAt = now;
    }
    this.buckets.set(key, b);
    if (this.buckets.size > 5000) this.prune();
    return locked;
  }

  /** A right PIN: forget the misses (the escalation too when `all`). */
  succeed(key: string, all = true): void {
    if (all) this.buckets.delete(key);
    else {
      const b = this.buckets.get(key);
      if (b) b.fails = 0;
    }
  }

  private prune(): void {
    const now = this.now();
    for (const [k, b] of this.buckets) if (b.lockUntil < now && now - b.lastAt > DAY) this.buckets.delete(k);
  }
}

/** What someone is told while a PIN is blocked on a device. */
const blockedText = (name: string, ms: number): string =>
  `Too many wrong PINs. ${name}'s PIN can't be used on this device for ${waitText(ms)}. A family admin can send a PIN reset link from Settings → Family.`;

/** A setup code Homewick makes for a new household: 8 letters and digits that cannot be mistaken for each other. */
export function newSetupCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

/**
 * How an invite, PIN reset or recovery code is kept in the database: as a hash, like a session or a device
 * credential, so a copy of the database (a backup, say) holds nothing that could be opened as a link.
 */
export const storedCode = (code: string): string => `sha256:${crypto.createHash('sha256').update(code).digest('hex')}`;

const waitText = (ms: number): string => {
  const mins = Math.ceil(ms / 60_000);
  return mins <= 1 ? 'a minute' : mins < 60 ? `${mins} minutes` : `${Math.ceil(mins / 60)} hour${mins > 60 ? 's' : ''}`;
};

/* ───────────────────────────── Step-up ───────────────────────────── */

interface StepUpEntry {
  sessionId: ID;
  memberId: ID;
  expiresAt: number;
}

interface AuthInternals {
  stepUps: Map<string, StepUpEntry>;
  /** The signed-in admin after checking the PIN they typed with this request (`parentPin`); throws otherwise. */
  confirmParent(req: FastifyRequest, pin: unknown): { id: ID; name: string };
  /**
   * For a handler that waits for something slow before it saves: looks up the session, its device and the person's
   * role again, and throws if the route is no longer theirs to use. `req.auth` then holds the role as it is now.
   */
  checkStillAllowed(req: FastifyRequest): void;
  /** Children now need a PIN: every child without one is signed out. */
  endChildSessionsWithoutPin(): void;
}

/** Who is doing a sensitive action (see "Step-up" in docs/ARCHITECTURE.md). */
export interface StepUpIdentity {
  memberId: ID;
  role: Role;
  name: string;
  /** True when it was done on a wall display after entering a PIN. */
  viaDisplay: boolean;
}

/** On a wall display a grown-up whose PIN no longer meets the rules is stopped, as on their own phone. */
function refuseOwedPin(row: MemberRow): void {
  if (row.role !== 'child' && row.pin_status !== 'ok') {
    throw httpError(403, 'pin_update_required', `${row.name} needs a new PIN first. Sign in on your own phone or computer to choose one.`);
  }
}

/** How the step-up token sent with this request is kept ('' when there is none). */
function stepUpKey(req: FastifyRequest): string {
  const raw = req.headers[STEP_UP_HEADER] ?? req.headers[LEGACY_STEP_UP_HEADER];
  const token = Array.isArray(raw) ? raw[0] : raw;
  return token ? sha256(token) : '';
}

function identify(req: FastifyRequest, opts: { adult?: boolean }, consume: boolean): StepUpIdentity {
  const auth = req.auth;
  if (!auth) throw httpError(401, 'unauthenticated', 'Please sign in');
  const app = req.server;
  if (auth.role !== 'display') {
    const member = auth.memberId ? app.getMember(auth.memberId) : null;
    if (!member) throw httpError(401, 'unauthenticated', 'Please sign in');
    if (opts.adult && member.role === 'child') throw forbidden('Only a grown-up can do that');
    return { memberId: member.id, role: member.role, name: member.name, viaDisplay: false };
  }
  if (req.homewickDisplay && !req.homewickDisplay.config.allowStepUp) {
    throw httpError(403, 'step_up_off', 'This can’t be done on this display. Use your phone instead.');
  }
  const store = app.homewickAuth.stepUps;
  const key = stepUpKey(req);
  const entry = req.homewickStepUp ?? (key ? store.get(key) : undefined);
  if (!entry || entry.sessionId !== auth.sessionId || entry.expiresAt < Date.now()) {
    if (entry && entry.expiresAt < Date.now()) store.delete(key);
    throw httpError(403, 'step_up_required', 'Choose who you are and enter your PIN to do this.');
  }
  if (consume) store.delete(key);
  const row = app.db.prepare('SELECT * FROM members WHERE id = ?').get(entry.memberId) as MemberRow | undefined;
  if (!row || !row.pin_hash) throw httpError(403, 'step_up_required', 'Choose who you are and enter your PIN to do this.');
  if (opts.adult && row.role === 'child') throw forbidden(`Only a grown-up can do that, ${row.name}.`);
  refuseOwedPin(row);
  return { memberId: row.id, role: row.role, name: row.name, viaDisplay: true };
}

/**
 * Who is doing this sensitive action? On a phone or browser: the signed-in member. On a wall display:
 * the member whose step-up token came with the request in `X-Homewick-Step-Up` — used up by this call,
 * so call it once, before changing anything. Throws 403 `step_up_required` without a valid token,
 * `step_up_off` when the display does not allow it, and `forbidden` for a child when `adult` is set.
 */
export function requireStepUp(req: FastifyRequest, opts: { adult?: boolean } = {}): StepUpIdentity {
  return identify(req, opts, true);
}

/** Like `requireStepUp` but leaves the token unused (null instead of throwing). */
export function peekStepUp(req: FastifyRequest, opts: { adult?: boolean } = {}): StepUpIdentity | null {
  try {
    return identify(req, opts, false);
  } catch {
    return null;
  }
}

/**
 * A change on a look-only display: the token is used up here, whether or not the route asks who it is, so one PIN
 * entry is good for one change. A route that does ask (`requireStepUp`) still gets the person, for this request only.
 */
function claimStepUp(req: FastifyRequest): boolean {
  if (!peekStepUp(req)) return false;
  const store = req.server.homewickAuth.stepUps;
  const key = stepUpKey(req);
  req.homewickStepUp = store.get(key) ?? null;
  store.delete(key);
  return true;
}

/* ───────────────────────────── Routes and guard ───────────────────────────── */

export function registerAuth(app: FastifyInstance): void {
  const db = app.db;
  const q = {
    members: db.prepare('SELECT * FROM members ORDER BY created_at'),
    member: db.prepare('SELECT * FROM members WHERE id = ?'),
    insertMember: db.prepare(
      'INSERT INTO members (id, name, color, avatar, role, birthday, pin_hash, pin_status, created_at) VALUES (@id, @name, @color, @avatar, @role, @birthday, @pin_hash, @pin_status, @created_at)',
    ),
    setPin: db.prepare('UPDATE members SET pin_hash = ?, pin_status = ? WHERE id = ?'),
    setPinStatus: db.prepare('UPDATE members SET pin_status = ? WHERE id = ?'),
    session: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    sessionById: db.prepare('SELECT * FROM sessions WHERE id = ?'),
    insertSession: db.prepare(
      'INSERT INTO sessions (id, token_hash, role, member_id, display_link_id, device_id, user_agent, ip, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ),
    grownUpTimes: db.prepare('SELECT since, until FROM member_grown_up_times WHERE member_id = ?'),
    usedAsGrownUp: db.prepare("UPDATE members SET used_as_grown_up_at = ? WHERE id = ? AND role <> 'child' AND used_as_grown_up_at IS NULL"),
    touchSession: db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ?, ip = ? WHERE id = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    displayLink: db.prepare('SELECT id, name, config FROM display_links WHERE id = ?'),
  };

  const sessionIds = (where: string, ...params: string[]): string[] => (db.prepare(`SELECT id FROM sessions WHERE ${where}`).all(...params) as { id: string }[]).map((r) => r.id);
  /** Sign one session out: it stops working, and its open live updates are closed, at once. */
  const endSession = (id: string): void => {
    q.deleteSession.run(id);
    app.bus.drop?.([id]);
  };
  /** The same for every session matching `where`. Returns how many there were. */
  const endSessions = (where: string, ...params: string[]): number => {
    const ids = sessionIds(where, ...params);
    db.prepare(`DELETE FROM sessions WHERE ${where}`).run(...params);
    app.bus.drop?.(ids);
    return ids.length;
  };

  const internals: AuthInternals = {
    stepUps: new Map(),
    confirmParent: (req, pin) => confirmParent(req, pin),
    checkStillAllowed: (req) => checkStillAllowed(req),
    endChildSessionsWithoutPin: () => void endSessions("member_id IN (SELECT id FROM members WHERE role = 'child' AND pin_hash IS NULL)"),
  };
  // Every statement here that changes a member also forgets the members read this turn.
  for (const k of ['insertMember', 'setPin', 'setPinStatus'] as const) {
    const stmt = q[k];
    const run = stmt.run.bind(stmt);
    (stmt as { run: typeof run }).run = ((...args: Parameters<typeof run>) => {
      forgetMembers();
      return run(...args);
    }) as typeof run;
  }
  app.decorate('homewickAuth', internals);

  const memberRow = (id: string) => q.member.get(id) as MemberRow | undefined;
  // The household's members are read many times while one request or job runs (the money forecast asks over a
  // hundred times). They are read once per turn of the event loop and kept until it ends, or until this file
  // changes a member, whichever comes first: never stale across requests.
  let membersNow: Member[] | null = null;
  const forgetMembers = () => {
    membersNow = null;
  };
  const allMembers = (): Member[] => {
    if (!membersNow) {
      membersNow = (q.members.all() as MemberRow[]).map(toMember);
      setImmediate(forgetMembers);
    }
    return [...membersNow];
  };

  app.decorate('listMembers', allMembers);
  app.decorate('getMember', (id: string) => {
    const row = memberRow(id);
    if (!row) throw notFound('No such family member');
    return toMember(row);
  });

  const activity = (
    req: FastifyRequest | null,
    entry: { action: string; recordType: string; recordId: ID | null; summary: string; memberId?: ID | null },
  ): void => {
    try {
      app.services.activity?.record({
        module: 'auth',
        url: null,
        adminOnly: true,
        ...entry,
        actor: { memberId: entry.memberId !== undefined ? entry.memberId : (req?.auth?.memberId ?? null), viaDisplay: req?.auth?.role === 'display' },
      });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
  };
  const deviceOf = (req: FastifyRequest) => describeDevice(String(req.headers['user-agent'] ?? '')).device;

  /** When someone the activity log shows as added as a child was made a grown-up; null when it does not say. */
  const loggedGrownUpSince = (memberId: ID): string | null => {
    const lines = db
      .prepare("SELECT at, action, summary FROM platform_activity WHERE module = 'auth' AND record_id = ? AND action IN ('member-added', 'member-joined', 'role-changed') ORDER BY at, rowid")
      .all(memberId) as { at: string; action: string; summary: string }[];
    if (!lines.some((l) => l.action !== 'role-changed' && l.summary.endsWith('(child)'))) return null;
    let since: string | null = null;
    for (const l of lines) if (l.action === 'role-changed') since = l.summary.endsWith(' is now a child') ? null : (since ?? l.at);
    return since;
  };

  /** Birthdays show on the calendar, in Occasions and in what is coming up: open screens read them again. */
  const birthdaysChanged = (): void => {
    for (const topic of ['events', 'occasions', 'agenda'] as const) app.bus.publish(topic);
  };

  /**
   * Two people cannot go by the same name: a request to trust a new device says who it is for by name, so a
   * name has to mean one person. (A household that already has two people with one name keeps them.)
   */
  function nameIsFree(name: string, exceptId: string | null = null): void {
    const wanted = nameKey(name);
    if (!wanted) throw badRequest('Please enter a name.');
    const taken = (q.members.all() as MemberRow[]).some((m) => m.id !== exceptId && nameKey(m.name) === wanted);
    if (taken) throw httpError(409, 'name_taken', 'Someone in the family already has that name. Add an initial or a nickname to tell them apart.');
  }

  function createMember(input: z.infer<typeof memberInput>, fallbackRole: Role): Member {
    nameIsFree(input.name);
    const count = (db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n;
    const role = input.role ?? fallbackRole;
    if (input.pin) checkPinStrength(app, input.pin, role);
    const row: MemberRow = {
      id: newId(),
      name: input.name,
      color: input.color ?? MEMBER_COLORS[count % MEMBER_COLORS.length],
      avatar: input.avatar ?? AVATARS[count % AVATARS.length],
      role,
      birthday: input.birthday ?? null,
      pin_hash: input.pin ? hashPin(input.pin) : null,
      pin_status: 'ok',
      was_grown_up_at: null,
      grown_up_since: null,
      created_at: nowIso(),
    };
    q.insertMember.run(row);
    return toMember(row);
  }

  /** When a member session stops being valid if left alone. */
  const memberExpiry = (createdAt: string, lastSeen: number) => new Date(Math.min(lastSeen + SESSION_IDLE_DAYS * DAY, Date.parse(createdAt) + SESSION_MAX_DAYS * DAY));

  function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string, expires: Date): void {
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie(req), expires });
  }

  /** Sign someone (or a wall display) in on this device. Every session belongs to a trusted device. */
  function startSession(req: FastifyRequest, reply: FastifyReply, role: SessionRole, memberId: string | null, displayLinkId: string | null, deviceId: string): void {
    // Changing who is signed in on this browser ends the session it had.
    if (req.auth) endSession(req.auth.sessionId);
    const token = randomToken();
    const now = new Date();
    const createdAt = now.toISOString();
    const expires = displayLinkId ? new Date(now.getTime() + DISPLAY_COOKIE_DAYS * DAY) : memberExpiry(createdAt, now.getTime());
    const id = newId();
    q.insertSession.run(
      id,
      sha256(token),
      role,
      memberId,
      displayLinkId,
      deviceId,
      String(req.headers['user-agent'] ?? '').slice(0, 300),
      String(req.ip ?? '').slice(0, 64),
      createdAt,
      createdAt,
      expires.toISOString(),
    );
    if (memberId) {
      devices.noteSignIn(deviceId, memberId);
      q.usedAsGrownUp.run(createdAt, memberId);
    }
    setSessionCookie(req, reply, token, displayLinkId ? expires : new Date(Date.parse(createdAt) + SESSION_MAX_DAYS * DAY));
    req.auth = { sessionId: id, role, memberId };
    if (displayLinkId) {
      const link = q.displayLink.get(displayLinkId) as { id: string; name: string; config: string } | undefined;
      req.homewickDisplay = link ? { id: link.id, name: link.name, config: withAreas(app, parseConfig(link.config)) } : null;
    }
  }

  /** Is this session still good? Member sessions slide; display sessions follow their link. */
  const sessionLive = (s: SessionRow, now = Date.now()): boolean => {
    if (s.display_link_id) return true;
    return now < memberExpiry(s.created_at, Date.parse(s.last_seen_at)).getTime();
  };

  const devices = createDeviceStore(app);

  function resolve(req: FastifyRequest, reply: FastifyReply): AuthContext | null {
    req.homewickDevice = devices.fromRequest(req);
    if (req.homewickDevice) devices.carryOver(req, reply);
    // A reverse proxy in front of Homewick may use the Authorization header for its own purposes,
    // so a bearer token that is not one of ours falls back to the session cookie instead of failing.
    const lookup = (token: string | undefined): SessionRow | null => {
      if (!token || token.length > 100) return null;
      const row = q.session.get(sha256(token)) as SessionRow | undefined;
      if (!row) return null;
      if (!sessionLive(row)) {
        endSession(row.id);
        return null;
      }
      return row;
    };
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    let s = lookup(bearer);
    let fromCookie = false;
    let legacyToken: string | undefined;
    if (!s) {
      s = lookup(req.cookies[COOKIE]);
      fromCookie = Boolean(s);
    }
    if (!s && req.cookies[LEGACY_COOKIE]) {
      s = lookup(req.cookies[LEGACY_COOKIE]);
      if (s) {
        fromCookie = true;
        legacyToken = req.cookies[LEGACY_COOKIE];
      }
    }
    if (!s) return null;

    // Where children need a PIN, a child without one has no session.
    if (s.member_id && pinRequiredFor(app, 'child')) {
      const who = memberRow(s.member_id);
      if (who?.role === 'child' && !who.pin_hash) {
        endSession(s.id);
        return null;
      }
    }

    // The session must belong to a device the household still trusts, and come from that device.
    let device = s.device_id ? devices.byId(s.device_id) : undefined;
    // From before trusted devices and not yet confirmed or approved: is its time up?
    if (device?.requested_via === 'migrated' && device.expires_at && device.expires_at < nowIso()) {
      trust.expireOld();
      device = devices.byId(device.id);
    }
    if (device?.status === 'pending' && device.requested_via === 'migrated' && !req.homewickDevice) {
      // Signed in before trusted devices, and not an admin's own: signed out here, this browser now waits for
      // an admin's approval (it is told so, and collects its credential once approved).
      trust.adoptMigrated(req, reply, device);
      endSession(s.id);
      reply.clearCookie(COOKIE, { path: '/' });
      reply.clearCookie(LEGACY_COOKIE, { path: '/' });
      return null;
    }
    if (!device || device.status !== 'approved') {
      endSession(s.id);
      return null;
    }
    if (!device.token_hash && device.requested_via === 'migrated' && !req.homewickDevice) {
      // Signed in before trusted devices existed: an admin's own (still to be confirmed with their PIN), or one an
      // admin has approved since. This session vouches for its browser, once: the credential goes to it.
      devices.issue(req, reply, device.id);
      req.homewickDevice = devices.byId(device.id) ?? null;
      activity(req, { action: 'device-kept', recordType: 'device', recordId: device.id, summary: `${device.kind === 'display' ? 'A wall display' : deviceOf(req)} signed in before trusted devices ${unverifiedMigrated(device) ? 'is waiting for its admin to confirm their PIN on it' : 'was kept as a trusted device, as an admin approved'}`, memberId: s.member_id });
    } else if (req.homewickDevice?.id !== device.id) {
      return null;
    }
    if (unverifiedMigrated(device)) {
      // Only its own admin, until they confirm their PIN on it (`pinUpdateOf`).
      // An admin with no PIN cannot confirm one, so their old session is not enough on its own: without this,
      // it could set a PIN for itself and then confirm the device with it.
      const who = s.member_id ? memberRow(s.member_id) : undefined;
      if (!who || who.role !== 'admin' || !who.pin_hash) {
        endSession(s.id);
        return null;
      }
    }

    // Signed in before 0.8.7: the same sign-in carries on under the new cookie name. The old cookie is left to
    // expire by itself, so going back to an earlier release keeps people signed in (signing out clears both).
    if (legacyToken) {
      setSessionCookie(req, reply, legacyToken, s.display_link_id ? new Date(Date.now() + DISPLAY_COOKIE_DAYS * DAY) : memberExpiry(s.created_at, Date.parse(s.last_seen_at)));
    }
    if (!req.routeOptions.config?.passive && Date.now() - Date.parse(s.last_seen_at) > 3_600_000) {
      const now = Date.now();
      const expires = s.display_link_id ? new Date(now + DISPLAY_COOKIE_DAYS * DAY) : memberExpiry(s.created_at, now);
      q.touchSession.run(new Date(now).toISOString(), expires.toISOString(), String(req.ip ?? '').slice(0, 64), s.id);
      devices.touch(device.id);
      // Keep a wall display's cookie fresh so the browser never drops it.
      if (fromCookie && s.display_link_id) setSessionCookie(req, reply, legacyToken ?? req.cookies[COOKIE]!, expires);
    }
    if (s.role === 'display') {
      const link = s.display_link_id ? (q.displayLink.get(s.display_link_id) as { id: string; name: string; config: string } | undefined) : undefined;
      if (!link || device.kind !== 'display') {
        endSession(s.id);
        return null;
      }
      req.homewickDisplay = { id: link.id, name: link.name, config: withAreas(app, parseConfig(link.config)) };
    } else if (device.kind === 'display') {
      // A member session never lives on a wall display.
      endSession(s.id);
      return null;
    }
    return { sessionId: s.id, role: s.role, memberId: s.member_id };
  }

  const parseConfig = (text: string) => {
    try {
      return cleanDisplayConfig(JSON.parse(text));
    } catch {
      return { ...DEFAULT_DISPLAY_CONFIG };
    }
  };

  /** A grown-up (or a child when the household requires it) signed in without a PIN must set one first. */
  const mustSetPin = (auth: AuthContext | null): boolean => {
    if (!auth?.memberId) return false;
    const row = memberRow(auth.memberId);
    return Boolean(row && !row.pin_hash && pinRequiredFor(app, row.role));
  };

  /**
   * What a grown-up must do before anything else: replace a PIN that does not meet today's rules ('change'),
   * confirm one saved under older rules ('confirm'), or, on their own device from before trusted devices,
   * confirm their PIN there before it is trusted ('confirm').
   */
  const pinUpdateOf = (req: FastifyRequest): 'confirm' | 'change' | null => {
    const auth = req.auth;
    if (!auth?.memberId) return null;
    const row = memberRow(auth.memberId);
    if (!row || row.role === 'child' || !row.pin_hash) return null;
    if (row.pin_status === 'weak') return 'change';
    if (row.pin_status === 'legacy' || unverifiedMigrated(req.homewickDevice)) return 'confirm';
    return null;
  };

  /**
   * Cross-site request forgery: a change must come from the household's own pages. Browsers say where a
   * request came from; other households' addresses (ralph.homewick.app and evil.homewick.app are the
   * same "site" to a browser, so SameSite cookies alone do not stop this) are refused.
   */
  const publicHost = (() => {
    try {
      return app.config.publicUrl ? new URL(app.config.publicUrl).host : '';
    } catch {
      return '';
    }
  })();
  function checkOrigin(req: FastifyRequest): void {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (req.headers['sec-fetch-site'] === 'cross-site') throw httpError(403, 'cross_origin', 'That request came from another website.');
    const origin = req.headers.origin;
    if (!origin) return;
    let host = '';
    try {
      host = origin === 'null' ? '' : new URL(origin).host;
    } catch {
      host = '';
    }
    // The proxy's word for the address is taken only from a proxy HOMEWICK_TRUST_PROXY lists (core/proxy.ts), and
    // only the entry that proxy added (the last), as Fastify does: earlier entries came from the client.
    const forwarded = app.proxyTrust.trusts(req.socket.remoteAddress) ? (String(req.headers['x-forwarded-host'] ?? '').split(',').pop() ?? '').trim() : '';
    const allowed = [req.headers.host, forwarded, publicHost].filter(Boolean);
    if (!host || !allowed.includes(host)) throw httpError(403, 'cross_origin', 'That request came from another website.');
  }

  /** What the route and its area ask of the person's role. */
  function checkRole(req: FastifyRequest, role: SessionRole): void {
    const cfg = req.routeOptions.config ?? {};
    if (cfg.admin && role !== 'admin') throw forbidden('Only a family admin can do that');
    if (cfg.adult && role !== 'admin' && role !== 'adult') throw forbidden('Only a grown-up can do that');
    // The grown-ups-only areas refuse children and wall displays on every route, whatever the route itself says.
    const area = moduleForPath(req.url.split('?')[0] ?? '');
    if ((role === 'child' || role === 'display') && area && ADULT_AREAS.has(area)) throw forbidden('Only a grown-up can do that');
  }

  /** The session, its device and the person's role, as they are now. All found by primary key. */
  const sessionNow = db.prepare(
    `SELECT s.role, m.role AS member_role FROM sessions s
     JOIN devices d ON d.id = s.device_id AND d.status = 'approved'
     LEFT JOIN members m ON m.id = s.member_id
     WHERE s.id = ?`,
  );

  /**
   * A change is checked again once its body is in, against the session, device and role as they are by then.
   */
  function checkStillAllowed(req: FastifyRequest): void {
    const open = Boolean(req.routeOptions.config?.public);
    // Signing in and joining need a trusted device rather than a session.
    if (open && req.homewickDevice && devices.byId(req.homewickDevice.id)?.status !== 'approved') req.homewickDevice = null;
    if (!req.auth) return;
    const now = sessionNow.get(req.auth.sessionId) as { role: SessionRole; member_role: Role | null } | undefined;
    if (!now) {
      req.auth = null;
      if (!open) throw httpError(401, 'unauthenticated', 'Please sign in');
      return;
    }
    req.auth = { ...req.auth, role: now.member_role ?? now.role };
    if (!open) checkRole(req, req.auth.role);
  }

  /* ─────────────── Global guard for /api and /media ─────────────── */
  app.decorateRequest('auth', null);
  app.decorateRequest('homewickDisplay', null);
  app.decorateRequest('homewickDevice', null);
  app.decorateRequest('homewickStepUp', null);
  app.decorateRequest('homewickPinUpdate', false);
  app.addHook('onRequest', async (req, reply) => {
    req.auth = resolve(req, reply);
    const path = req.url.split('?')[0] ?? '';
    // The matched route as well as the address: if they ever disagreed, the guard still applies (app.ts
    // refuses the spellings that could make them differ).
    const route = req.routeOptions.url ?? '';
    const guardedPath = (p: string) => p.startsWith('/api/') || p.startsWith('/media/');
    if (!guardedPath(path) && !guardedPath(route)) return;
    checkOrigin(req);
    const cfg = req.routeOptions.config ?? {};
    if (cfg.public) {
      // Place search is for the first-run setup page; after that only trusted devices may use it.
      if ((path === '/api/geocode' || path === '/api/geocode/lookup') && setupComplete() && ((!req.auth && !req.homewickDevice) || unverifiedMigrated(req.homewickDevice))) throw httpError(401, 'unauthenticated', 'Please sign in');
      return;
    }
    if (!req.auth) throw httpError(401, 'unauthenticated', 'Please sign in');
    // A change or upload kept on a device for one person is never applied as whoever has signed in there since.
    const meant = req.headers[CHANGE_OWNER_HEADER.toLowerCase()];
    if (meant !== undefined && meant !== (req.auth.memberId ?? `display:${req.homewickDisplay?.id ?? ''}`)) {
      throw httpError(401, SIGNED_IN_CHANGED, 'Someone else is signed in on this device now.');
    }
    const { role } = req.auth;
    checkRole(req, role);
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    const area = moduleForPath(path);
    if (role === 'display') {
      if (write && !cfg.displayWritable) throw forbidden('The wall display is read-only here');
      const d = req.homewickDisplay;
      if (d && area && d.config.areas !== null && !d.config.areas.includes(area)) {
        throw httpError(403, 'display_area_off', 'This display isn’t set up to show that');
      }
      // A look-only display still lets someone who has entered their PIN act (the route checks the token).
      if (d && write && !d.config.allowTicks && path !== '/api/auth/step-up' && path !== '/api/auth/logout' && !claimStepUp(req)) {
        throw httpError(403, 'display_look_only', 'This display is set to look only');
      }
    }
    // A grown-up whose PIN predates today's rules: nothing private or changeable until it is checked or replaced.
    // On an admin's device from before trusted devices that they have not yet confirmed: nothing at all beyond
    // confirming the PIN or signing out (not even the live stream, which says what changed in the household).
    if (pinUpdateOf(req)) {
      // For a route that is open to everyone but shows grown-ups more.
      req.homewickPinUpdate = true;
      const kept = unverifiedMigrated(req.homewickDevice);
      const allowedNow = path === '/api/auth/logout' || path === '/api/auth/pin-upgrade' || (path === '/api/stream' && !kept);
      const guarded = write || cfg.admin || cfg.adult || (area && ADULT_AREAS.has(area)) || path.startsWith('/api/security/') || path.startsWith('/api/auth/') || kept;
      if (!allowedNow && guarded) throw httpError(403, 'pin_update_required', 'Please update your PIN first.');
    }
    // A grown-up who still owes a PIN (none yet, or one to confirm or replace) reads what a child may: search, the
    // agenda, files and the like leave out what is for grown-ups only. The settings and live updates are as ever.
    if (!write && (role === 'admin' || role === 'adult')) {
      const noPinYet = mustSetPin(req.auth);
      if (noPinYet && (cfg.admin || cfg.adult || (area && ADULT_AREAS.has(area)))) throw httpError(403, 'pin_required', 'Please set your PIN first.');
      if ((noPinYet || pinUpdateOf(req)) && path !== '/api/settings' && path !== '/api/stream') req.auth = { ...req.auth, role: 'child' };
    }
  });

  // The body is in: before the route runs, who is asking is looked up again.
  app.addHook('preHandler', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    checkStillAllowed(req);
    // A file upload's body is read by the route itself, so it is checked once more when the last part has arrived.
    if (req.isMultipart?.()) {
      const parts = req.parts.bind(req);
      req.parts = async function* (options) {
        yield* parts(options);
        checkStillAllowed(req);
      };
    }
  });

  // Signed in from before PINs were required: nothing changes until a PIN is set (body needed, so a later hook).
  app.addHook('preHandler', async (req) => {
    if (!req.auth?.memberId || req.method === 'GET' || req.method === 'HEAD') return;
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') || path === '/api/auth/logout') return;
    if (!mustSetPin(req.auth)) return;
    const settingOwnPin =
      req.method === 'PATCH' &&
      path === `/api/members/${req.auth.memberId}` &&
      typeof (req.body as { pin?: unknown } | null)?.pin === 'string';
    if (!settingOwnPin) throw httpError(403, 'pin_required', 'Please set your PIN first.');
  });

  const setupComplete = () => (db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n > 0;

  function sessionOf(req: FastifyRequest): Session | null {
    const auth = req.auth;
    if (!auth) return null;
    const row = auth.memberId ? memberRow(auth.memberId) : undefined;
    const d = req.homewickDisplay;
    const update = pinUpdateOf(req);
    return {
      role: auth.role,
      member: row ? toMember(row) : null,
      ...(mustSetPin(auth) && { mustSetPin: true }),
      ...(update && { pinUpdate: update }),
      ...(auth.role === 'display' && d && { display: { id: d.id, name: d.name } }),
    };
  }

  /* ───────────────────────────── Wrong-PIN limits ───────────────────────────── */

  // How often a PIN may be guessed and when guessing is blocked: core/pin-limits.ts. Kept in the database.
  const pinLimits = new PinLimits(db);
  /** Tell the admins someone's PIN is being guessed (once a day per person and device). */
  const warnAdmins = (row: MemberRow, req: FastifyRequest, body: string) => {
    const admins = (q.members.all() as MemberRow[]).filter((m) => m.role === 'admin').map((m) => m.id);
    void app.services.notify
      ?.send({ kind: 'security', title: `Wrong PINs for ${row.name}`, body, url: '/settings/devices', memberIds: admins, dedupeKey: `pin-guessing-${row.id}-${req.homewickDevice?.id ?? 'x'}-${new Date().toISOString().slice(0, 10)}` })
      .catch((err: unknown) => app.log.warn({ err }, 'could not send the wrong-PIN notification'));
  };

  /** Check a PIN with the limits applied. Throws 429 while paused or blocked and 401 for a wrong PIN. */
  function checkPin(req: FastifyRequest, row: MemberRow, pin: string | undefined, what = 'sign-in'): void {
    // Every PIN is typed on a device (a session cannot exist without one); the address stands in only if not.
    const deviceId = req.homewickDevice?.id ?? `ip:${req.ip}`;
    const here = hereKey(row.id, deviceId);
    const person = personKey(row.id);
    const device = deviceKey(deviceId);
    const waits = [pinLimits.waitFor(here), pinLimits.waitFor(person), pinLimits.waitFor(device)];
    const wait = waits.reduce((a, b) => (b.ms > a.ms ? b : a));
    if (wait.ms > 0) throw httpError(429, 'locked', wait.blocked ? blockedText(row.name, wait.ms) : `Too many wrong PINs. Try again in ${waitText(wait.ms)}.`);
    if (pin && row.pin_hash && verifyPin(pin, row.pin_hash)) {
      for (const key of [here, person, device]) pinLimits.succeed(key);
      notePinStatus(row, pin);
      q.usedAsGrownUp.run(nowIso(), row.id);
      return;
    }
    const hitHere = pinLimits.fail(here, PIN_RULES_HERE);
    // A device counts towards the pause on every device only until its own first pause, so one device alone never
    // pauses someone everywhere. The demo's sample PINs are on the sign-in page, so they are never paused everywhere.
    const pauses = pinLimits.level(here);
    const everywhere = !(app.config.demo && demoPerson(row.name)) && (pauses === 0 || (pauses === 1 && hitHere.ms > 0));
    const hitPerson = everywhere ? pinLimits.fail(person, PIN_RULES_PERSON) : { ms: 0, blocked: false };
    const hitDevice = pinLimits.fail(device, PIN_RULES_DEVICE);
    activity(req, {
      action: 'pin-failed',
      recordType: 'member',
      recordId: row.id,
      summary: `Wrong PIN for ${row.name} (${what}) on ${deviceOf(req)}`,
    });
    const hit = [hitHere, hitPerson, hitDevice].reduce((a, b) => (b.ms > a.ms ? b : a));
    if (hit.ms > 0) {
      const onDevice = hitHere.ms > 0 || hitPerson.ms > 0;
      activity(req, {
        action: 'locked',
        recordType: 'member',
        recordId: row.id,
        summary: hit.blocked
          ? `${row.name}'s PIN was blocked on ${deviceOf(req)} for ${waitText(hit.ms)} after too many wrong PINs`
          : onDevice
            ? `${row.name}'s sign-in was paused for ${waitText(hit.ms)} after too many wrong PINs`
            : `Sign-in from one device was paused for ${waitText(hit.ms)} after too many wrong PINs`,
      });
      // A block, or a third pause in a row, is worth a parent's attention.
      if (hit.blocked) warnAdmins(row, req, `Someone typed the wrong PIN for ${row.name} many times on ${deviceOf(req)}. Their PIN is blocked on that device for ${waitText(hit.ms)}.`);
      else if (pinLimits.level(here) === 3) warnAdmins(row, req, `Someone keeps typing the wrong PIN for ${row.name} on ${deviceOf(req)}.`);
      throw httpError(429, 'locked', hit.blocked ? blockedText(row.name, hit.ms) : `Too many wrong PINs. Try again in ${waitText(hit.ms)}.`);
    }
    // Say so before the pause, not only after it.
    const left = Math.min(pinLimits.triesLeft(here, PIN_RULES_HERE), pinLimits.triesLeft(person, PIN_RULES_PERSON), pinLimits.triesLeft(device, PIN_RULES_DEVICE));
    throw httpError(401, 'wrong_pin', left === 1 ? 'That PIN is not right. One more wrong try and signing in pauses for a while.' : 'That PIN is not right');
  }

  /** Wrong PINs one invite link takes from devices nobody has approved before it stops working. */
  const LINK_PIN_TRIES = 5;
  /**
   * The PIN typed with an invite link on a device nobody has approved. Counted on the link alone, not with the sign-in
   * limits above: a wrong one never pauses the person on the devices they already use.
   */
  function checkPinOnLink(req: FastifyRequest, row: MemberRow, code: string, pin: string): void {
    if (row.pin_hash && verifyPin(pin, row.pin_hash)) {
      notePinStatus(row, pin);
      return;
    }
    const { pin_misses: misses } = db.prepare('UPDATE invites SET pin_misses = pin_misses + 1 WHERE code = ? RETURNING pin_misses').get(code) as { pin_misses: number };
    activity(req, { action: 'pin-failed', recordType: 'member', recordId: row.id, summary: `Wrong PIN for ${row.name} (invite link) on ${deviceOf(req)}` });
    if (misses >= LINK_PIN_TRIES) {
      db.prepare('UPDATE invites SET expires_at = ? WHERE code = ?').run(justPast(), code);
      activity(req, { action: 'locked', recordType: 'member', recordId: row.id, summary: `An invite link for ${row.name} stopped working after too many wrong PINs` });
      throw httpError(410, 'invite_expired', 'Too many wrong PINs, so this link has stopped working. Ask a family admin for a new one.');
    }
    throw httpError(401, 'wrong_pin', misses === LINK_PIN_TRIES - 1 ? 'That PIN is not right. One more wrong try and this link stops working.' : 'That PIN is not right');
  }

  /** The only moment a PIN itself is known: note whether it meets today's rules (never the PIN). */
  function notePinStatus(row: MemberRow, pin: string): void {
    if (row.role === 'child') return;
    const status = pinStatusFor(app, pin, row.role);
    if (status !== row.pin_status) q.setPinStatus.run(status, row.id);
  }

  /**
   * Fresh parent verification for a security change: the signed-in admin types their own PIN with the
   * request (`parentPin`). Checked with the same limits as sign-in. Never accepted from a wall display.
   */
  function confirmParent(req: FastifyRequest, pin: unknown): { id: ID; name: string } {
    const auth = req.auth;
    if (!auth?.memberId || auth.role !== 'admin') throw forbidden('Only a family admin can do that');
    const row = memberRow(auth.memberId);
    if (!row) throw httpError(401, 'unauthenticated', 'Please sign in');
    if (row.role !== 'admin') throw forbidden('Only a family admin can do that');
    if (!row.pin_hash) throw httpError(403, 'pin_required', 'Please set your PIN first.');
    if (typeof pin !== 'string' || !pin) throw httpError(403, 'parent_pin_required', 'Enter your PIN to confirm this.');
    checkPin(req, row, pin, 'confirming a security change');
    return { id: row.id, name: row.name };
  }

  /**
   * Demo server only: the sample people's names, roles and PINs stay as the sign-in page lists them,
   * so one visitor cannot lock the next out before the data resets. Everything else stays editable.
   */
  const keepDemoPerson = (row: MemberRow, what: string): void => {
    if (app.config.demo && demoPerson(row.name)) {
      throw httpError(403, 'demo_locked', `This is the demo household: ${row.name}'s ${what} can't be changed, so everyone can sign in with the details on the sign-in page. The demo resets itself every few hours.`);
    }
  };

  /* ───────────────────────────── Trusted devices ───────────────────────────── */

  const trust: Trust = registerTrust(app, {
    store: devices,
    memberRows: () => q.members.all() as MemberRow[],
    confirmParent,
    activity,
    startDisplaySession(req, reply, device: DeviceRow) {
      if (device.display_link_id && q.displayLink.get(device.display_link_id)) startSession(req, reply, 'display', null, device.display_link_id, device.id);
    },
    dropSessions: (ids) => app.bus.drop?.(ids),
    startMemberSession(req, reply, device) {
      const row = device.requested_by ? memberRow(device.requested_by) : undefined;
      if (!row || (!row.pin_hash && pinRequiredFor(app, row.role))) return;
      startSession(req, reply, row.role, row.id, null, device.id);
      activity(req, { action: 'signed-in', recordType: 'member', recordId: row.id, summary: `${row.name} signed in on ${deviceOf(req)}, just approved`, memberId: row.id });
    },
    removeJoinedMember(req, memberId, by) {
      const row = memberRow(memberId);
      if (!row) return;
      removeMember(req, row, `${by.name} turned down ${row.name}'s request to join, so ${row.name} was removed from the family`);
    },
  });

  /*
   * Never locked out: when the household has people but no admin has a device that can approve others (after the
   * update to trusted devices, or once the last one is removed; an admin with no PIN cannot approve anything),
   * say on every start how to get back in. Only
   * someone who can run commands on the server can do it (src/cli.ts reset-pin).
   */
  if (setupComplete()) {
    // The same rule as for approving. A device from before trusted devices is given its credential by the admin's
    // own session, so it counts while that session lasts.
    const usable =
      approvingDevices(db).length > 0 ||
      db
        .prepare(
          `SELECT 1 FROM devices d JOIN sessions s ON s.device_id = d.id JOIN members m ON m.id = s.member_id
           WHERE d.status = 'approved' AND d.kind = 'member' AND d.requested_via = 'migrated' AND m.role = 'admin'
             AND m.pin_hash IS NOT NULL AND s.expires_at > ?`,
        )
        .get(nowIso()) !== undefined;
    if (!usable) {
      app.log.warn(
        'No family admin has a trusted device, so nobody can approve new ones. To get back in, run on the server: ' +
          'node --import tsx src/cli.ts reset-pin "<admin name>" (with Docker: docker compose exec homewick node --import tsx src/cli.ts reset-pin "<admin name>") ' +
          'and open the link within 30 minutes. See "Recovery" in docs/SECURITY.md.',
      );
    }
  }

  /*
   * The demo household trusts every visitor's browser, so that anyone can look around. Only when all of this holds:
   * HOMEWICK_DEMO=1, the data folder is marked as a demo folder (core/demo.ts refuses to start on any other), the
   * outbound network guard is on, and the synthetic household's admin is there. Otherwise it fails closed: devices
   * need approval as in any household, and the log says why.
   */
  let demoRefusalLogged = false;
  const demoAutoTrust = (): boolean => {
    if (!app.config.demo) return false;
    const synthetic = (q.members.all() as MemberRow[]).some((m) => m.role === 'admin' && demoPerson(m.name)?.role === 'admin');
    const ok = isDemoDataDir(app.config.dataDir) && networkGuardActive() && synthetic;
    if (!ok && !demoRefusalLogged) {
      demoRefusalLogged = true;
      app.log.error('Demo mode is on, but this does not look like the isolated demo household (marked data folder, network guard, sample people). Devices are not trusted automatically: they need approval as usual.');
    }
    return ok;
  };

  /** The demo trusts this many new browsers an hour from one network, which leaves room on the list for the others. */
  const DEMO_BROWSERS_PER_HOUR = 200;
  const demoBrowsers = new Map<string, number[]>();
  const demoRoom = (req: FastifyRequest): boolean => {
    const key = clientKey(String(req.ip ?? ''));
    const hour = Date.now() - 3_600_000;
    const recent = (demoBrowsers.get(key) ?? []).filter((t) => t > hour);
    if (recent.length >= DEMO_BROWSERS_PER_HOUR) return false;
    if (demoBrowsers.size >= 5_000 && !demoBrowsers.has(key)) demoBrowsers.clear();
    demoBrowsers.set(key, [...recent, Date.now()]);
    return true;
  };

  /* ───────────────────────────── Links and requests that no longer stand ───────────────────────────── */

  const justPast = () => new Date(Date.now() - 1000).toISOString();

  /**
   * Someone's PIN has changed: reset links for them, requests to trust a device made before it, and actions they
   * confirmed on a wall display but have not done yet, stop working.
   */
  function endForOldPin(memberId: ID): void {
    for (const [key, entry] of internals.stepUps) if (entry.memberId === memberId) internals.stepUps.delete(key);
    db.prepare(`UPDATE invites SET expires_at = ? WHERE member_id = ? AND kind IN ('reset', 'recovery') AND used_at IS NULL`).run(justPast(), memberId);
    trust.cancelRequestsOf(memberId);
  }

  /** Someone is no longer an admin: what they made that has not been used yet stops working. */
  function endLinksMadeBy(memberId: ID): void {
    db.prepare('UPDATE invites SET expires_at = ? WHERE created_by = ? AND used_at IS NULL').run(justPast(), memberId);
    // A wall display they paired with a start.homewick.app code that has not collected it yet.
    db.prepare(`UPDATE devices SET status = 'expired', request_hash = NULL WHERE requested_via = 'start' AND decided_by = ? AND status = 'approved' AND token_hash IS NULL`).run(memberId);
  }

  /* ───────────────────────────── Routes ───────────────────────────── */

  const untrustedStatus = (done: boolean, device: DeviceTrust): AuthStatus => ({ setupComplete: done, householdName: '', session: null, members: [], device });

  app.get('/api/auth/status', { config: { public: true } }, async (req, reply): Promise<AuthStatus> => {
    const done = setupComplete();
    // Before setup there is no household yet: the welcome screen gets the install's default look.
    if (!done) {
      return {
        ...untrustedStatus(false, { status: 'none' }),
        appearance: app.settings.get().appearance,
        ...(app.config.setupToken ? { setupCodeRequired: true } : {}),
        ...(app.config.cloud ? { cloud: true } : {}),
      };
    }
    // The demo household is made up and resets itself: any visitor's browser is trusted at once (`demoAutoTrust`).
    if (app.config.demo && !req.homewickDevice && demoAutoTrust() && demoRoom(req)) trust.approveHere(req, reply, { via: 'demo', requestedBy: null });
    const device = trust.standing(req, reply);
    const here = req.homewickDevice;
    if (!here) return untrustedStatus(true, device);
    // A trusted wall display signs itself back in (its sessions are its own).
    if (here.kind === 'display' && !req.auth && here.display_link_id && q.displayLink.get(here.display_link_id)) {
      startSession(req, reply, 'display', null, here.display_link_id, here.id);
    }
    return {
      setupComplete: done,
      householdName: app.settings.get().householdName,
      appearance: app.settings.get().appearance,
      session: sessionOf(req),
      device,
      // A wall display has no sign-in screen: it does not need the family list. A device kept from before trusted
      // devices, not yet confirmed, only needs its admins (nobody else can sign in on it).
      members:
        here.kind === 'display'
          ? []
          : (q.members.all() as MemberRow[]).filter((r) => !unverifiedMigrated(here) || r.role === 'admin').map((r) => ({
              id: r.id,
              name: r.name,
              color: r.color,
              avatar: r.avatar,
              hasPin: Boolean(r.pin_hash),
              canSignIn: Boolean(r.pin_hash) || !pinRequiredFor(app, r.role),
            })),
      // Only present in demo mode, so a real install's answer is exactly as before.
      ...(app.config.demo ? { demo: true, demoGuide: demoGuide((q.members.all() as MemberRow[]).map((r) => ({ id: r.id, name: r.name, role: r.role }))) } : {}),
    };
  });

  // Whose session this browser has, and nothing else: the service worker asks before it shows a push. Asking does not
  // keep the session alive.
  app.get('/api/auth/who', { config: { public: true, passive: true } }, async (req): Promise<{ who: string | null }> => ({
    who: req.auth ? (req.auth.memberId ?? `display:${req.homewickDisplay?.id ?? ''}`) : null,
  }));

  // A new, empty household that anyone can reach must not go to whoever finds it first. If the installer has not
  // chosen a setup code (HOMEWICK_SETUP_TOKEN), Homewick makes one and prints it in its own log, which only they
  // can read; the first-run page asks for it.
  const setupMisses = new Map<string, number[]>();
  let generatedSetupCode = false;
  if (!app.config.setupToken && app.config.setupCodeAuto && !setupComplete()) {
    app.config.setupToken = newSetupCode();
    generatedSetupCode = true;
    const code = app.config.setupToken;
    app.addHook('onReady', async () => {
      if (!setupComplete()) app.log.warn(`This household has not been set up yet. Setup code: ${code}  Open Homewick in a browser and type this code on the first page. (To choose your own code, set HOMEWICK_SETUP_TOKEN.)`);
    });
  }

  app.post('/api/auth/setup', { config: { public: true } }, async (req, reply): Promise<Session> => {
    if (setupComplete()) throw httpError(409, 'already_setup', 'This household is already set up');
    const body = parse(
      z.object({
        householdName: z.string().trim().min(1).max(60),
        member: memberInput.extend({ pin: pinSchema }),
        locationName: z.string().max(120).optional(),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        postcode: z.string().max(12).optional(),
        // Checked before anything is created, so a zone the server does not know leaves the household unset up.
        timezone: z.string().max(64).refine((tz) => tz === '' || isTimeZone(tz), TIME_ZONE_MESSAGE).optional(),
        setupToken: z.string().max(200).optional(),
      }),
      req.body,
    );
    // Checked before anything is created: a half position must not leave a member behind and no household.
    const position = coordinateProblem(body.latitude, body.longitude);
    if (position) throw httpError(400, 'validation', position);
    if (app.config.setupToken) {
      // A few wrong codes are a typing slip; many are someone guessing.
      const from = clientKey(String(req.ip ?? ''));
      const hour = Date.now() - 3_600_000;
      const recent = (key: string) => (setupMisses.get(key) ?? []).filter((t) => t > hour);
      // A long code (made by Homewick, or 16 characters or more) is still taken when it is right, also once
      // everyone's wrong codes have reached the shared limit.
      const full = recent('all').length >= 100;
      const longCode = generatedSetupCode || app.config.setupToken.length >= 16;
      const tooMany = () => httpError(429, 'too_many_requests', 'Too many wrong setup codes. Try again in an hour.');
      if (recent(from).length >= 10 || (full && !longCode)) throw tooMany();
      // A code Homewick made itself is read without regard to case, spaces or the dash; one you chose is exact.
      const tidy = (v: string) => (generatedSetupCode ? v.toUpperCase().replace(/[^A-Z0-9]/g, '') : v);
      const given = Buffer.from(tidy(body.setupToken ?? ''));
      const want = Buffer.from(tidy(app.config.setupToken));
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        for (const key of full ? [from] : [from, 'all']) setupMisses.set(key, [...recent(key), Date.now()]);
        if (setupMisses.size > 20_000) for (const [k, v] of setupMisses) if (k !== 'all' && !v.some((t) => t > hour)) setupMisses.delete(k);
        if (setupMisses.size > 20_000) setupMisses.clear();
        if (full) throw tooMany();
        const left = !body.setupToken?.trim();
        if (app.config.cloud) throw httpError(403, 'setup_token', left ? 'Enter the setup code from your welcome email.' : 'That setup code isn’t right. Check your welcome email.');
        throw httpError(403, 'setup_token', left ? 'Enter the setup code. It is in the server’s log, or ask whoever installed Homewick.' : 'That setup code isn’t right. Check the server’s log, or ask whoever installed Homewick.');
      }
    }
    const member = createMember({ ...body.member, role: 'admin' }, 'admin');
    app.settings.patch({
      householdName: body.householdName,
      ...(body.locationName !== undefined && { locationName: body.locationName }),
      ...(body.latitude !== undefined && { latitude: body.latitude }),
      ...(body.longitude !== undefined && { longitude: body.longitude }),
      ...(body.postcode !== undefined && { postcode: body.postcode }),
      ...(body.timezone && { timezone: body.timezone }),
    });
    // The household's first device: whoever sets it up is its first parent, on this device.
    const device = trust.approveHere(req, reply, { via: 'setup', requestedBy: member.id });
    startSession(req, reply, 'admin', member.id, null, device.id);
    activity(req, { action: 'device-approved', recordType: 'device', recordId: device.id, summary: `${member.name} set up the household on ${deviceOf(req)}`, memberId: member.id });
    return { role: 'admin', member };
  });

  /** A device the household has approved for people (not a wall display), or a refusal saying why. */
  const memberDevice = (req: FastifyRequest): DeviceRow => {
    const here = req.homewickDevice;
    if (!here) throw httpError(403, 'device_not_trusted', 'This device needs a family admin’s approval before anyone can sign in here.');
    if (here.kind === 'display') throw httpError(403, 'display_device', 'This is a wall display. Sign in on your own phone or computer.');
    return here;
  };

  app.post('/api/auth/login', { config: { public: true } }, async (req, reply): Promise<Session> => {
    const here = memberDevice(req);
    const body = parse(z.object({ memberId: z.string().max(60), pin: z.string().max(12).optional() }), req.body);
    const row = memberRow(body.memberId);
    if (!row) throw notFound('No such family member');
    // A device from before trusted devices that its admin has not confirmed: only an admin, with their PIN, may use it.
    if (unverifiedMigrated(here) && (row.role !== 'admin' || !row.pin_hash)) {
      throw httpError(403, 'device_not_trusted', 'A family admin needs to sign in here with their PIN first, or approve this device from another one.');
    }
    if (row.pin_hash) checkPin(req, row, body.pin);
    else if (pinRequiredFor(app, row.role)) {
      throw httpError(403, 'pin_not_set', `${row.name} needs a PIN before signing in here. Ask a family admin for a sign-in link.`);
    }
    // An admin has just proved their PIN on this device: from before trusted devices, it is now trusted.
    if (unverifiedMigrated(here) && row.role === 'admin') {
      trust.verifyMigrated(here, row.id);
      req.homewickDevice = devices.byId(here.id) ?? null;
    }
    startSession(req, reply, row.role, row.id, null, here.id);
    activity(req, { action: 'signed-in', recordType: 'member', recordId: row.id, summary: `${row.name} signed in on ${deviceOf(req)}`, memberId: row.id });
    const fresh = memberRow(row.id)!;
    const update = pinUpdateOf(req);
    return { role: fresh.role, member: toMember(fresh), ...(update && { pinUpdate: update }) };
  });

  const clearSessionCookies = (reply: FastifyReply) => {
    reply.clearCookie(COOKIE, { path: '/' });
    reply.clearCookie(LEGACY_COOKIE, { path: '/' });
  };

  /** The phones and computers that are theirs alone, by the rule in core/trust.ts. */
  const onlyUsedBy = (memberId: ID) => devices.usedBy(memberId).filter((d) => !d.shared);

  /** How the trusted ones of these devices are called, for telling a person about them. */
  const deviceNames = (list: DeviceRow[]) => list.filter((d) => d.status === 'approved').map((d) => d.name || describeDevice(d.user_agent).device);

  /** A household keeps at least one device from which an admin can approve others, as in Trusted devices. */
  function keepAnApprovingDevice(deviceId: string): void {
    const approving = approvingDevices(db);
    if (approving.length === 1 && approving[0] === deviceId) {
      throw httpError(400, 'only_admin_device', 'This is the only device a family admin can approve others from, so it can’t be forgotten. Add another one for an admin first, or sign out without forgetting it.');
    }
  }

  /**
   * "Forget this device too", for a phone that is lost, sold or handed on: it stops being trusted and everyone on it
   * is signed out, so it has to be approved again. The browser it is asked from also loses its device cookies.
   */
  function forgetDevice(req: FastifyRequest, reply: FastifyReply, deviceId: string): void {
    const ids = sessionIds('device_id = ?', deviceId);
    devices.revoke(deviceId, req.auth?.memberId ?? null);
    app.bus.drop?.(ids);
    if (deviceId !== req.homewickDevice?.id) return;
    for (const name of [DEVICE_COOKIE, LEGACY_DEVICE_COOKIE, REQUEST_COOKIE, LEGACY_REQUEST_COOKIE]) reply.clearCookie(name, { path: '/' });
  }

  app.post('/api/auth/logout', async (req, reply) => {
    const body = parse(z.object({ forget: z.boolean().optional() }), req.body ?? {});
    const auth = req.auth!;
    const here = req.homewickDevice;
    if (body.forget && here) keepAnApprovingDevice(here.id);
    endSession(auth.sessionId);
    clearSessionCookies(reply);
    if (body.forget && here) {
      forgetDevice(req, reply, here.id);
      const who = auth.memberId ? memberRow(auth.memberId)?.name : undefined;
      activity(req, { action: 'device-revoked', recordType: 'device', recordId: here.id, summary: `${who ? `${who}'s ` : ''}${deviceOf(req)} was signed out and is no longer a trusted device` });
      app.bus.publish('members');
    }
    return { ok: true };
  });

  /* A grown-up's PIN saved under older rules: confirm it, and replace it if it is too short or too easy. */
  app.post('/api/auth/pin-upgrade', async (req) => {
    const auth = req.auth!;
    if (!auth.memberId) throw forbidden('Only a family member can do that');
    const body = parse(z.object({ currentPin: z.string().max(12), newPin: pinSchema.optional() }), req.body);
    const row = memberRow(auth.memberId);
    if (!row?.pin_hash) throw badRequest('There is no PIN to update');
    checkPin(req, row, body.currentPin, 'updating PIN');
    // On their own device from before trusted devices, an admin's PIN is what keeps it trusted.
    if (unverifiedMigrated(req.homewickDevice) && row.role === 'admin') {
      trust.verifyMigrated(req.homewickDevice!, row.id);
      req.homewickDevice = devices.byId(req.homewickDevice!.id) ?? null;
    }
    const now = memberRow(row.id)!;
    if (body.newPin) {
      keepDemoPerson(row, 'PIN');
      checkPinStrength(app, body.newPin, row.role);
      if (body.newPin === body.currentPin) throw httpError(400, 'same_pin', 'Choose a different PIN from the one you have now.');
      q.setPin.run(hashPin(body.newPin), 'ok', row.id);
      // As with any changed PIN: whoever got in elsewhere with the old, easier one is signed out.
      endSessions('member_id = ? AND id != ?', row.id, auth.sessionId);
      endForOldPin(row.id);
      activity(req, { action: 'pin-changed', recordType: 'member', recordId: row.id, summary: `${row.name} chose a new PIN that meets the new rules` });
      app.bus.publish('members');
      return { ok: true, changed: true };
    }
    if (now.pin_status === 'ok') return { ok: true, changed: false };
    throw httpError(409, 'new_pin_needed', 'Your PIN needs to be at least 6 digits and not easy to guess. Please choose a new one.');
  });

  /* Step-up: someone identifies themselves on a wall display for one sensitive action. */
  app.post('/api/auth/step-up', { config: { displayWritable: true } }, async (req): Promise<StepUpGrant> => {
    const body = parse(z.object({ memberId: z.string().max(60), pin: z.string().max(12) }), req.body);
    if (req.homewickDisplay && !req.homewickDisplay.config.allowStepUp) {
      throw httpError(403, 'step_up_off', 'This can’t be done on this display. Use your phone instead.');
    }
    const row = memberRow(body.memberId);
    if (!row) throw notFound('No such family member');
    if (!row.pin_hash) throw httpError(403, 'pin_not_set', `${row.name} needs to set a PIN first (on their phone, in Settings → Me).`);
    checkPin(req, row, body.pin, 'confirming an action');
    // Read again: checking the PIN is when a grown-up's is found to be too weak.
    refuseOwedPin(memberRow(row.id)!);
    const token = randomToken(24);
    const expiresAt = Date.now() + STEP_UP_MS;
    const store = internals.stepUps;
    for (const [k, v] of store) if (v.expiresAt < Date.now()) store.delete(k);
    store.set(sha256(token), { sessionId: req.auth!.sessionId, memberId: row.id, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString(), member: { id: row.id, name: row.name, role: row.role } };
  });

  /* Invites: an admin (after entering their PIN) makes a link/QR for someone to join or sign in on a new phone. */
  app.post('/api/auth/invites', { config: { admin: true } }, async (req): Promise<Invite> => {
    // "Someone new": the admin decides whether they join as a grown-up or a child; the person joining cannot.
    const body = parse(z.object({ memberId: z.string().nullable().optional(), role: z.enum(['adult', 'child']).optional(), parentPin: z.string().max(12).optional() }), req.body ?? {});
    const parent = confirmParent(req, body.parentPin);
    if (body.memberId && !memberRow(body.memberId)) throw notFound('No such family member');
    const code = randomToken(9);
    const expiresAt = new Date(Date.now() + INVITE_HOURS * 3_600_000).toISOString();
    const role = body.memberId ? null : (body.role ?? 'child');
    db.prepare('INSERT INTO invites (code, member_id, expires_at, role, created_by) VALUES (?, ?, ?, ?, ?)').run(storedCode(code), body.memberId ?? null, expiresAt, role, parent.id);
    activity(req, { action: 'invite-created', recordType: 'member', recordId: body.memberId ?? null, summary: `An invite link was made${body.memberId ? ` for ${memberRow(body.memberId)?.name}` : ` for someone new (${role === 'adult' ? 'a grown-up' : 'a child'})`}` });
    return { code, url: `${originOf(req)}/join?code=${code}`, memberId: body.memberId ?? null, role, expiresAt };
  });

  const liveInvite = (code: string): InviteRow => {
    // Codes are kept as a hash. One made before that (still good for a few days at most) is found as it was stored.
    const inv = (db.prepare('SELECT * FROM invites WHERE code = ?').get(storedCode(code)) ?? (code.startsWith('sha256:') ? undefined : db.prepare('SELECT * FROM invites WHERE code = ?').get(code))) as InviteRow | undefined;
    if (inv?.used_at) throw httpError(410, 'invite_used', 'This link has already been used. Ask a family admin for a new one.');
    // A recovery link trusts the device it is opened on, which is only for someone who is still an admin.
    const lapsed = inv?.kind === 'recovery' && inv.member_id !== null && memberRow(inv.member_id)?.role !== 'admin';
    if (!inv || inv.expires_at < nowIso() || lapsed) throw httpError(410, 'invite_expired', 'This link has expired. Ask a family admin for a new one.');
    return inv;
  };

  /** What the join page must ask for: a new PIN, their existing PIN, or an optional one. */
  const pinAsk = (inv: InviteRow, row: MemberRow | undefined): 'new' | 'existing' | 'optional' => {
    if (!row) return 'optional';
    if (inv.kind === 'reset' || inv.kind === 'recovery') return 'new';
    if (row.pin_hash) return 'existing';
    return pinRequiredFor(app, row.role) ? 'new' : 'optional';
  };

  app.get<{ Params: { code: string } }>('/api/auth/invites/:code', { config: { public: true } }, async (req) => {
    const inv = liveInvite(req.params.code);
    const row = inv.member_id ? memberRow(inv.member_id) : undefined;
    return {
      householdName: app.settings.get().householdName,
      kind: inv.kind === 'recovery' ? 'reset' : inv.kind,
      pin: pinAsk(inv, row),
      childPinsRequired: app.settings.get().security?.childPinsRequired === true,
      // Whether this device will need a parent's approval after joining (it does unless it is trusted already).
      needsApproval: !req.homewickDevice && inv.kind !== 'recovery',
      member: row ? { id: row.id, name: row.name, color: row.color, avatar: row.avatar, hasPin: Boolean(row.pin_hash), role: row.role } : null,
      // "Someone new": the role an admin chose for them. The join page shows it; it cannot change it.
      newRole: row ? null : inviteRole(inv),
    };
  });

  app.post('/api/auth/join', { config: { public: true } }, async (req, reply): Promise<JoinResult> => {
    const body = parse(z.object({ code: z.string().max(40), member: memberInput.optional(), pin: pinSchema.optional(), replaceSession: z.boolean().optional() }), req.body);
    if (req.homewickDevice?.kind === 'display') throw httpError(403, 'display_device', 'This is a wall display. Open the link on your own phone or computer.');
    const inv = liveInvite(body.code);
    // This device is already signed in as someone else: joining would sign them out here, so it only goes ahead when
    // the request says the person agreed. Checked first, before anything is changed or any PIN is tried.
    const signedInAs = req.auth?.memberId && req.auth.memberId !== inv.member_id ? memberRow(req.auth.memberId) : undefined;
    if (signedInAs && body.replaceSession !== true) {
      throw httpError(409, 'session_in_use', `This device is signed in as ${signedInAs.name}. Opening this invite would sign ${signedInAs.name} out here.`);
    }
    // Someone's existing PIN is checked first, outside the transaction below, so a wrong one stays in the activity log.
    const invited = inv.member_id ? memberRow(inv.member_id) : undefined;
    if (invited && pinAsk(inv, invited) === 'existing') {
      if (!body.pin) throw httpError(400, 'pin_needed', `Enter ${invited.name}'s PIN`);
      if (req.homewickDevice) checkPin(req, invited, body.pin);
      else checkPinOnLink(req, invited, inv.code, body.pin);
    }
    // One transaction: if anything below fails (a weak PIN, a link spent a moment ago), nothing is kept.
    // On a device nobody has approved, joining ends by asking a parent to trust it. If that request cannot be
    // made right now (too many are waiting), say so before anything changes: the link stays good for another try.
    if (!req.homewickDevice && inv.kind !== 'recovery') trust.ensureCanRequest(req);
    let joinedNew = false;
    let newPin = false;
    let signedOut: string[] = [];
    const member = db.transaction((): Member => {
      let member: Member;
      if (inv.member_id) {
        const row = memberRow(inv.member_id);
        if (!row) throw httpError(410, 'invite_expired', 'This link has expired or was already used. Ask a family admin for a new one.');
        const ask = pinAsk(inv, row);
        if (ask === 'existing') {
          /* checked above */
        } else if (ask === 'new' || body.pin) {
          if (!body.pin) throw httpError(400, 'pin_needed', row.role === 'child' ? 'Choose a PIN' : 'Choose a PIN of 6 to 12 digits');
          checkPinStrength(app, body.pin, row.role);
          q.setPin.run(hashPin(body.pin), 'ok', row.id);
          q.usedAsGrownUp.run(nowIso(), row.id);
          newPin = true;
        }
        // Their first PIN: what was signed in as them without one is signed out.
        if (newPin && !row.pin_hash) {
          signedOut = sessionIds('member_id = ?', row.id);
          db.prepare('DELETE FROM sessions WHERE member_id = ?').run(row.id);
        }
        if (inv.kind === 'reset' || inv.kind === 'recovery') {
          // A reset is for a forgotten or exposed PIN: every other device signed in as them is signed out.
          signedOut.push(...sessionIds('member_id = ?', row.id));
          db.prepare('DELETE FROM sessions WHERE member_id = ?').run(row.id);
          // A new PIN chosen with a link from an admin (or the server) starts with a clean slate.
          pinLimits.clearPerson(row.id);
          activity(req, { action: 'pin-reset', recordType: 'member', recordId: row.id, summary: `${row.name} chose a new PIN with a ${inv.kind === 'recovery' ? 'recovery' : 'reset'} link`, memberId: row.id });
        } else if (ask === 'new') {
          activity(req, { action: 'pin-set', recordType: 'member', recordId: row.id, summary: `${row.name} set their PIN`, memberId: row.id });
        }
        member = app.getMember(row.id);
      } else {
        if (!body.member) throw badRequest('Tell us who is joining');
        // The admin chose the role when making the link; whatever the joining page sends is ignored.
        const role: Role = inviteRole(inv);
        if (role === 'child' && body.member.birthday) throw forbidden(CHILD_BIRTHDAY);
        const pin = body.pin ?? body.member.pin ?? undefined;
        if (!pin && pinRequiredFor(app, role)) throw httpError(400, 'pin_needed', role === 'child' ? 'Choose a PIN' : 'Choose a PIN of 6 to 12 digits');
        member = createMember({ ...body.member, role, pin: pin ?? null }, 'adult');
        activity(req, { action: 'member-joined', recordType: 'member', recordId: member.id, summary: `${member.name} joined with an invite link (${role === 'adult' ? 'grown-up' : 'child'})`, memberId: member.id });
        joinedNew = true;
      }
      // Used up only once everything above has worked, so a weak PIN can be tried again with the same link.
      // Spent with a condition, so a link can never be used twice, even by two requests at once.
      const spent = db.prepare('UPDATE invites SET used_at = ? WHERE code = ? AND used_at IS NULL AND expires_at >= ?').run(nowIso(), inv.code, nowIso());
      if (spent.changes !== 1) throw httpError(410, 'invite_expired', 'This link has expired or was already used. Ask a family admin for a new one.');
      return member;
    })();
    app.bus.drop?.(signedOut);
    if (joinedNew && member.birthday) birthdaysChanged();
    // Before this device asks to be trusted below, so that its own request stands.
    if (newPin) endForOldPin(member.id);
    app.bus.publish('members');

    let here = req.homewickDevice;
    // A recovery link comes from the server's own command line: whoever holds it controls the server.
    if (!here && inv.kind === 'recovery') {
      here = trust.approveHere(req, reply, { via: 'recovery', requestedBy: member.id });
      activity(req, { action: 'device-approved', recordType: 'device', recordId: here.id, summary: `${member.name}'s ${deviceOf(req)} was trusted with a recovery link from the server`, memberId: member.id });
    }
    if (!here) {
      // Joining never approves a device: a parent still has to say yes to this one.
      // Someone new: turning this request down removes the person this join made (see trust.ts, reject).
      return { session: null, device: trust.request(req, reply, { via: 'invite', kind: 'member', requestedBy: member.id, joinedMember: joinedNew }) };
    }
    startSession(req, reply, member.role, member.id, null, here.id);
    activity(req, { action: 'signed-in', recordType: 'member', recordId: member.id, summary: `${member.name} signed in on ${deviceOf(req)} with a link`, memberId: member.id });
    return { session: { role: member.role, member: app.getMember(member.id) }, device: trust.standing(req, reply) };
  });

  /* PIN reset: an admin (after entering their own PIN) makes a one-time link (24 hours) to choose a new PIN. */
  app.post<{ Params: { id: string } }>('/api/members/:id/reset-pin', { config: { admin: true } }, async (req): Promise<PinResetLink> => {
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    const row = memberRow(req.params.id);
    if (!row) throw notFound('No such family member');
    keepDemoPerson(row, 'PIN');
    const parent = confirmParent(req, body.parentPin);
    const link = createResetLink(db, row.id, originOf(req), 'reset', parent.id);
    activity(req, { action: 'pin-reset-link', recordType: 'member', recordId: row.id, summary: `A PIN reset link was made for ${row.name}` });
    return link;
  });

  /* ───────────────────────────── Sessions (where each person is signed in) ───────────────────────────── */

  const toDevice = (s: SessionRow & { display_name?: string | null }, current: string | null): DeviceSession => {
    const d = describeDevice(s.user_agent);
    return {
      id: s.id,
      kind: s.display_link_id ? 'display' : d.kind,
      memberId: s.member_id,
      displayLinkId: s.display_link_id,
      displayName: s.display_name ?? null,
      device: d.device,
      signedInAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      expiresAt: s.display_link_id ? null : memberExpiry(s.created_at, Date.parse(s.last_seen_at)).toISOString(),
      current: s.id === current,
    };
  };

  app.get('/api/auth/devices', async (req): Promise<DeviceSession[]> => {
    const auth = req.auth!;
    if (auth.role === 'display') throw forbidden('A wall display cannot see devices');
    const rows = (
      auth.role === 'admin'
        ? db.prepare('SELECT s.*, d.name AS display_name FROM sessions s LEFT JOIN display_links d ON d.id = s.display_link_id ORDER BY s.last_seen_at DESC').all()
        : db.prepare('SELECT s.*, NULL AS display_name FROM sessions s WHERE s.member_id = ? ORDER BY s.last_seen_at DESC').all(auth.memberId)
    ) as (SessionRow & { display_name: string | null })[];
    // Devices only one person has used: the ones "Forget this device too" is offered for without a second thought.
    const theirs = new Map<string, Set<string>>();
    const onlyTheirs = (r: SessionRow): boolean => {
      if (!r.member_id || !r.device_id) return false;
      let ids = theirs.get(r.member_id);
      if (!ids) theirs.set(r.member_id, (ids = new Set(onlyUsedBy(r.member_id).map((d) => d.id))));
      return ids.has(r.device_id);
    };
    return rows.filter((r) => sessionLive(r)).map((r) => ({ ...toDevice(r, auth.sessionId), onlyTheirs: onlyTheirs(r) }));
  });

  app.delete<{ Params: { id: string } }>('/api/auth/devices/:id', async (req, reply) => {
    const auth = req.auth!;
    if (auth.role === 'display') throw forbidden('A wall display cannot sign devices out');
    const s = q.sessionById.get(req.params.id) as SessionRow | undefined;
    if (!s || (auth.role !== 'admin' && s.member_id !== auth.memberId)) throw notFound('No such device');
    const body = parse(z.object({ forget: z.boolean().optional(), parentPin: z.string().max(12).optional() }), req.body ?? {});
    const forget = body.forget ? s.device_id : null;
    // Anyone may give up the device in their hand, or one nobody else has used. Any other takes an admin and their
    // PIN, as in Trusted devices. Checked before anything changes.
    if (forget && forget !== req.homewickDevice?.id && !(auth.memberId && onlyUsedBy(auth.memberId).some((d) => d.id === forget))) {
      if (auth.role !== 'admin') throw forbidden('Someone else uses that device too. Ask a family admin to remove it in Trusted devices.');
      confirmParent(req, body.parentPin);
    }
    if (forget) keepAnApprovingDevice(forget);
    endSession(s.id);
    if (s.id === auth.sessionId) clearSessionCookies(reply);
    if (forget) forgetDevice(req, reply, forget);
    const owner = s.member_id ? memberRow(s.member_id) : undefined;
    const label = s.display_link_id ? 'a wall display' : `${owner ? `${owner.name}'s ` : ''}${describeDevice(s.user_agent).device}`;
    activity(req, { action: 'signed-out-device', recordType: 'session', recordId: s.id, summary: `${label} was signed out${forget ? ' and is no longer a trusted device' : ''}` });
    app.bus.publish('members');
    return { ok: true };
  });

  app.post('/api/auth/devices/sign-out-others', async (req, reply) => {
    const auth = req.auth!;
    if (!auth.memberId) throw forbidden('A wall display cannot sign devices out');
    const body = parse(z.object({ forget: z.boolean().optional() }), req.body ?? {});
    // "Forget them too" reaches only the devices nobody else uses; a shared one is signed out and stays trusted.
    // Read before anyone is signed out, and every device of theirs that stays trusted is named in the answer.
    const theirs = devices.usedBy(auth.memberId).filter((d) => d.id !== req.homewickDevice?.id);
    const forget = body.forget ? theirs.filter((d) => !d.shared) : [];
    const stillTrusted = deviceNames(theirs.filter((d) => !forget.includes(d)));
    const n = endSessions('member_id = ? AND id != ?', auth.memberId, auth.sessionId);
    for (const d of forget) forgetDevice(req, reply, d.id);
    const gone = forget.filter((d) => d.status === 'approved').length;
    const note = gone ? `. ${gone === 1 ? '1 device is no longer trusted' : `${gone} devices are no longer trusted`}` : '';
    if (n || gone) activity(req, { action: 'signed-out-others', recordType: 'member', recordId: auth.memberId, summary: `${memberRow(auth.memberId)?.name ?? 'Someone'} signed out ${n} other device${n === 1 ? '' : 's'}${note}` });
    app.bus.publish('members');
    return { ok: true, signedOut: n, ...(stillTrusted.length && { stillTrusted }) };
  });

  /* ───────────────────────────── Wall display settings ───────────────────────────── */

  const configSchema = z
    .object({
      panels: z.array(z.string()).max(30).nullable(),
      layoutId: z.string().max(40).nullable(),
      pinnedListIds: z.array(z.string().max(40)).max(20).nullable(),
      areas: z.array(z.string()).max(30).nullable(),
      place: z.enum(['hallway', 'kitchen', 'private']).nullable(),
      allowTicks: z.boolean(),
      allowStepUp: z.boolean(),
      // Unknown values are cleaned to null ("follow the household") by cleanDisplayConfig.
      palette: z.string().max(40).nullable(),
      theme: z.string().max(10).nullable(),
      // Checked by cleanDisplayConfig, which reads anything unknown as "follow the household".
      seasonal: z.object({ mode: z.string().max(40), movement: z.boolean() }).nullable(),
    })
    .partial();

  type LinkRow = { id: string; name: string; config: string; created_at: string; last_seen: string | null; n: number };
  const listLinks = () =>
    db
      .prepare(
        `SELECT d.id, d.name, d.config, d.created_at, MAX(s.last_seen_at) AS last_seen, COUNT(s.id) AS n
         FROM display_links d LEFT JOIN sessions s ON s.display_link_id = d.id GROUP BY d.id ORDER BY d.created_at`,
      )
      .all() as LinkRow[];
  /** The areas a display's routes answer at the moment, for telling an admin what it can see. */
  const areasNow = (config: DisplayDeviceConfig): ModuleKey[] => {
    const { areas } = withAreas(app, config);
    // Medicines never reach a display, whatever it is set up to show (modules/medicines).
    return MODULE_KEYS.filter((k) => !ADULT_AREAS.has(k) && k !== 'medicines' && app.moduleEnabled(k) && (areas === null || areas.includes(k)));
  };
  const toLink = (r: LinkRow): DisplayLink => ({
    id: r.id,
    name: r.name,
    url: '',
    createdAt: r.created_at,
    config: parseConfig(r.config),
    lastSeenAt: r.last_seen,
    sessions: r.n,
    areas: areasNow(parseConfig(r.config)),
  });

  app.get('/api/auth/display-links', { config: { admin: true } }, async () => listLinks().map((r) => toLink(r)));

  // Display settings only: a screen joins by showing a pairing code that a parent types in (Settings → Trusted devices).
  app.post('/api/auth/display-links', { config: { admin: true } }, async (req): Promise<DisplayLink> => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(40).default('Wall display'), config: configSchema.optional() }), req.body ?? {});
    const config = cleanDisplayConfig(body.config ?? {});
    const row = { id: newId(), name: body.name, created_at: nowIso() };
    db.prepare('INSERT INTO display_links (id, name, key_hash, created_at, config) VALUES (?, ?, ?, ?, ?)').run(row.id, row.name, sha256(randomToken(24)), row.created_at, JSON.stringify(config));
    activity(req, { action: 'display-link-created', recordType: 'display', recordId: row.id, summary: `Wall display settings "${row.name}" were made` });
    return { id: row.id, name: row.name, url: '', createdAt: row.created_at, config, lastSeenAt: null, sessions: 0, areas: areasNow(config) };
  });

  // Letting a screen show more areas takes the admin's PIN, whether by its areas, its place or its own panels. Its name and
  // look, or fewer areas, do not. So does going from areas chosen by hand to a place: from then on the areas follow the
  // panels, and the layouts that displays share can be changed without a PIN.
  app.patch<{ Params: { id: string } }>('/api/auth/display-links/:id', { config: { admin: true } }, async (req): Promise<DisplayLink> => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(40).optional(), config: configSchema.optional(), parentPin: z.string().max(12).optional() }), req.body ?? {});
    const current = db.prepare('SELECT * FROM display_links WHERE id = ?').get(req.params.id) as { id: string; name: string; config: string } | undefined;
    if (!current) throw notFound('No such display');
    const before = parseConfig(current.config);
    const config = body.config ? cleanDisplayConfig(body.config, before) : before;
    const could = withAreas(app, before);
    const can = withAreas(app, config);
    if (widensAreas(could.areas, can.areas) || (before.areas && config.place)) confirmParent(req, body.parentPin);
    db.prepare('UPDATE display_links SET name = ?, config = ? WHERE id = ?').run(body.name ?? current.name, JSON.stringify(config), current.id);
    recordDisplayAreas(app, req, { id: current.id, name: body.name ?? current.name }, could, can);
    app.bus.publish('settings');
    // An open live connection keeps the areas it started with (or the panels they come from): close it, and the
    // display opens one with the new areas.
    const reach = (c: DisplayDeviceConfig) => JSON.stringify([c.areas, c.place, c.place && [c.layoutId, c.panels]]);
    if (reach(config) !== reach(before)) app.bus.drop?.(sessionIds('display_link_id = ?', current.id));
    return toLink(listLinks().find((r) => r.id === current.id)!);
  });

  // Removing a display's settings removes the screens using them from the trusted devices: the admin's PIN, as for any device.
  app.delete<{ Params: { id: string } }>('/api/auth/display-links/:id', { config: { admin: true } }, async (req) => {
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    confirmParent(req, body.parentPin);
    const link = db.prepare('SELECT name FROM display_links WHERE id = ?').get(req.params.id) as { name: string } | undefined;
    // The screens using these settings stop being trusted too.
    for (const d of db.prepare(`SELECT id FROM devices WHERE display_link_id = ? AND status IN ('approved', 'pending')`).all(req.params.id) as { id: string }[]) {
      const ids = sessionIds('device_id = ?', d.id);
      devices.revoke(d.id, req.auth?.memberId ?? null);
      app.bus.drop?.(ids);
    }
    endSessions('display_link_id = ?', req.params.id);
    db.prepare('DELETE FROM display_links WHERE id = ?').run(req.params.id);
    if (link) activity(req, { action: 'display-link-removed', recordType: 'display', recordId: req.params.id, summary: `The wall display "${link.name}" was signed out and its settings removed` });
    app.bus.publish('members');
    return { ok: true };
  });

  app.get('/api/auth/display', async (req): Promise<DisplayInfo> => {
    const d: DisplayAccess | null = req.auth?.role === 'display' ? req.homewickDisplay : null;
    if (!d) throw forbidden('Only a wall display can ask this');
    const s = scheduleIfEntitled(app, app.settings.get());
    const at = new Date();
    return effectiveDisplay(d, s, readLayouts(db), at, dayDates(app, s, at));
  });

  /**
   * Old display links (made before pairing codes). The link no longer signs a screen in by itself: the
   * screen asks to be trusted, and a parent approves it in Settings → Trusted devices.
   */
  app.get<{ Querystring: { key?: string } }>('/api/auth/display-login', { config: { public: true } }, async (req, reply) => {
    const link =
      req.query.key && req.query.key.length <= 100
        ? (db.prepare('SELECT id, name FROM display_links WHERE key_hash = ?').get(sha256(req.query.key)) as { id: string; name: string } | undefined)
        : undefined;
    if (!link) throw httpError(401, 'bad_display_key', 'This display link is no longer valid');
    if (!req.homewickDevice) trust.request(req, reply, { via: 'display-link', kind: 'display', requestedBy: null, displayLinkId: link.id });
    return reply.redirect('/');
  });

  /* ───────────────────────────── Members ───────────────────────────── */

  // A wall display shows names and avatars; it never gets anyone's birthday. (It keeps `hasPin`: its step-up
  // dialog only offers people who can confirm with a PIN.)
  app.get('/api/members', async (req) => (req.auth?.role === 'display' ? allMembers().map(({ wasGrownUp: _mark, ...m }) => ({ ...m, birthday: null })) : allMembers()));

  // Adding someone (a child especially) is a parent's decision: their PIN, now. It never trusts a device.
  app.post('/api/members', { config: { admin: true } }, async (req): Promise<Member> => {
    const body = parse(memberInput.extend({ parentPin: z.string().max(12).optional() }), req.body);
    const parent = confirmParent(req, body.parentPin);
    const { parentPin: _drop, ...input } = body;
    const member = createMember(input, 'adult');
    activity(req, { action: 'member-added', recordType: 'member', recordId: member.id, summary: `${parent.name} added ${member.name} (${member.role === 'child' ? 'child' : member.role === 'admin' ? 'admin' : 'grown-up'})` });
    app.bus.publish('members');
    if (member.birthday) birthdaysChanged();
    return member;
  });

  app.patch<{ Params: { id: string } }>('/api/members/:id', async (req): Promise<Member> => {
    const row = memberRow(req.params.id);
    if (!row) throw notFound('No such family member');
    const auth = req.auth!;
    const isAdmin = auth.role === 'admin';
    const self = auth.memberId === row.id;
    if (!isAdmin && !self) throw forbidden('You can only edit your own profile');
    const body = parse(memberInput.partial().extend({ currentPin: z.string().max(12).optional(), parentPin: z.string().max(12).optional() }), req.body);
    if (body.pin !== undefined) keepDemoPerson(row, 'PIN');
    if (body.name !== undefined && body.name !== row.name) {
      keepDemoPerson(row, 'name');
      nameIsFree(body.name, row.id);
    }
    if (body.role && body.role !== row.role) keepDemoPerson(row, 'role');
    // A child's birthday is set by a family admin. Sending the one already saved is fine, so the rest of the form still saves.
    if (self && row.role === 'child' && body.birthday !== undefined && body.birthday !== row.birthday) throw forbidden(CHILD_BIRTHDAY);
    const roleChange = Boolean(body.role && body.role !== row.role);
    if (roleChange) {
      if (!isAdmin) throw forbidden('Only an admin can change roles');
      if (row.role === 'admin' && adminCount() <= 1) throw badRequest('There has to be at least one admin');
    }
    // Someone else's PIN (a child's) or anyone's role: the admin confirms with their own PIN.
    if (roleChange || (body.pin !== undefined && !self)) confirmParent(req, body.parentPin);
    const role = body.role ?? row.role;
    let pinHash = row.pin_hash;
    let pinStatus = row.pin_status;
    let pinChange: 'set' | 'changed' | 'removed' | null = null;
    // A grown-up's PIN is their own, and stays so for someone who was a grown-up here and is now a child.
    const ownPinOnly = row.role !== 'child' || Boolean(row.was_grown_up_at);
    const useResetLink = () => httpError(403, 'use_reset_link', `Send ${row.name} a PIN reset link instead, so they choose their own PIN.`);
    if (body.pin !== undefined) {
      if (body.pin === null) {
        if (!row.pin_hash) {
          /* nothing to remove */
        } else if (pinRequiredFor(app, role)) {
          throw httpError(400, 'pin_needed', role === 'child' ? 'Children need a PIN in this household' : 'Grown-ups need a PIN');
        } else {
          // Removing your own PIN needs it typed now, so whoever picks up a signed-in tablet cannot take it off.
          if (self) {
            if (!body.currentPin) throw httpError(400, 'current_pin_needed', 'Enter your current PIN to remove it');
            checkPin(req, row, body.currentPin, 'removing PIN');
          } else if (ownPinOnly) {
            throw useResetLink();
          }
          pinHash = null;
          pinChange = 'removed';
        }
      } else {
        checkPinStrength(app, body.pin, role);
        if (row.pin_hash && self) {
          // Changing your own PIN needs the old one, so a borrowed phone cannot lock someone out.
          if (!body.currentPin) throw httpError(400, 'current_pin_needed', 'Enter your current PIN to change it');
          checkPin(req, row, body.currentPin, 'changing PIN');
        } else if (row.pin_hash && !self && ownPinOnly) {
          // An admin cannot quietly change another grown-up's PIN: they send a reset link instead.
          throw useResetLink();
        }
        pinHash = hashPin(body.pin);
        pinStatus = 'ok';
        pinChange = row.pin_hash ? 'changed' : 'set';
      }
    }
    // A child made a grown-up keeps a PIN that may be too short for a grown-up: it is checked at their next sign-in.
    if (roleChange && role !== 'child' && row.role === 'child' && pinHash && pinChange === null) pinStatus = 'legacy';
    const signedIn = () => Boolean(db.prepare('SELECT 1 FROM sessions WHERE member_id = ? UNION ALL SELECT 1 FROM auth_device_members WHERE member_id = ? LIMIT 1').get(row.id, row.id));
    const fromStart = () => Boolean(db.prepare("SELECT 1 FROM member_grown_up_times WHERE member_id = ? AND since = ''").get(row.id));
    // Someone made a grown-up before those times were noted: the activity log may show they were added as a child.
    const known = row.role !== 'child' && role === 'child' && !row.grown_up_since && !fromStart() ? { ...row, grown_up_since: loggedGrownUpSince(row.id) } : row;
    const history = roleHistory(known, role, signedIn, fromStart, nowIso());
    if (history.grownUp) db.prepare('INSERT OR IGNORE INTO member_grown_up_times (member_id, since, until) VALUES (?, ?, ?)').run(row.id, history.grownUp.since, history.grownUp.until);
    db.prepare('UPDATE members SET name = ?, color = ?, avatar = ?, role = ?, birthday = ?, pin_hash = ?, pin_status = ?, was_grown_up_at = ?, grown_up_since = ?, used_as_grown_up_at = COALESCE(used_as_grown_up_at, ?) WHERE id = ?').run(
      body.name ?? row.name,
      body.color ?? row.color,
      body.avatar ?? row.avatar,
      role,
      body.birthday === undefined ? row.birthday : body.birthday,
      pinHash,
      pinStatus,
      history.wasGrownUpAt,
      history.grownUpSince,
      history.usedAsGrownUpAt,
      row.id,
    );
    forgetMembers();
    if (self && (pinChange === 'set' || pinChange === 'changed')) q.usedAsGrownUp.run(nowIso(), row.id);
    if (roleChange) {
      if (row.role === 'admin') endLinksMadeBy(row.id);
      // A link made for them was made for the role they had.
      db.prepare('UPDATE invites SET expires_at = ? WHERE member_id = ? AND used_at IS NULL').run(justPast(), row.id);
      db.prepare('UPDATE sessions SET role = ? WHERE member_id = ?').run(body.role, row.id);
      activity(req, { action: 'role-changed', recordType: 'member', recordId: row.id, summary: `${row.name} is now ${role === 'admin' ? 'an admin' : role === 'adult' ? 'a grown-up' : 'a child'}` });
    }
    if (pinChange) {
      // A changed PIN ends that person's sessions everywhere else: whoever knew the old one is signed out.
      endSessions('member_id = ? AND id != ?', row.id, self ? (req.auth?.sessionId ?? '') : '');
      if (!self) pinLimits.clearPerson(row.id);
      endForOldPin(row.id);
      const who = self ? `${row.name} ${pinChange === 'removed' ? 'removed their PIN' : pinChange === 'set' ? 'set their PIN' : 'changed their PIN'}` : `${row.name}'s PIN was ${pinChange === 'removed' ? 'removed' : 'set'} by an admin`;
      activity(req, { action: `pin-${pinChange}`, recordType: 'member', recordId: row.id, summary: who });
    }
    // Someone with no PIN who is given more rights comes in again with a new link, or with a PIN set in this same step.
    if (roleChange && !row.pin_hash && RANK[role] > RANK[row.role]) {
      endSessions('member_id = ?', row.id);
      trust.cancelRequestsOf(row.id);
    }
    if (roleChange) {
      for (const listener of roleChangedListeners) {
        try {
          listener(row.id, { from: row.role, to: role });
        } catch (err) {
          tidyFailed(err);
        }
      }
    }
    app.bus.publish('members');
    const birthday = body.birthday === undefined ? row.birthday : body.birthday;
    if (birthday !== row.birthday || (birthday && body.name !== undefined && body.name !== row.name)) birthdaysChanged();
    // An open live connection keeps the role it started with: close it, and the page opens one with the new role.
    if (roleChange) app.bus.drop?.(sessionIds('member_id = ?', row.id));
    return app.getMember(row.id);
  });

  const removedListeners: ((memberId: string) => void)[] = [];
  const beforeRemovedListeners: ((memberId: string) => void | Promise<unknown>)[] = [];
  const roleChangedListeners: ((memberId: string, change: { from: MemberRow['role']; to: MemberRow['role'] }) => void)[] = [];
  app.services.members = {
    onRemoved: (listener) => void removedListeners.push(listener),
    beforeRemoved: (listener) => void beforeRemovedListeners.push(listener),
    onRoleChanged: (listener) => void roleChangedListeners.push(listener),
    isFormerGrownUp: (memberId) => allMembers().some((m) => m.id === memberId && m.wasGrownUp === true),
    grownUpTimes: (memberId) => q.grownUpTimes.all(memberId) as { since: string; until: string }[],
    settledGrownUp: (memberId) => {
      const row = memberRow(memberId);
      return Boolean(row && row.role !== 'child' && Date.now() - Date.parse(row.grown_up_since ?? row.created_at) >= SETTLED_GROWN_UP_MS);
    },
  };
  const tidyFailed = (err: unknown) => app.log.error({ err }, 'An area could not tidy up after a family member was removed');

  const adminCount = () => (db.prepare(`SELECT COUNT(*) AS n FROM members WHERE role = 'admin'`).get() as { n: number }).n;

  // Removing someone signs them out everywhere. A phone or computer they asked for or signed in on stops being
  // trusted, unless a grown-up or a child with a PIN uses it too. A phone they added with a code that only children
  // without a PIN use stays trusted, as it may be theirs to keep. The answer names all of these.
  // It cannot be undone, so the admin confirms with their own PIN, here on the server, whatever the page did.
  app.delete<{ Params: { id: string } }>('/api/members/:id', { config: { admin: true } }, async (req) => {
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    const row = memberRow(req.params.id);
    if (!row) throw notFound('No such family member');
    keepDemoPerson(row, 'membership');
    if (row.role === 'admin' && adminCount() <= 1) throw badRequest('There has to be at least one admin');
    const parent = confirmParent(req, body.parentPin);
    const left = removeMember(req, row, `${parent.name} removed ${row.name} from the family`);
    return { ok: true, ...Object.fromEntries(Object.entries(left).filter(([, names]) => names.length)) };
  });

  /**
   * Remove someone: signed out everywhere, and every area tidies up after them. Returns the names of the phones and
   * computers that are no longer trusted, of theirs that still are, and of the wall displays they set up, which carry
   * on working.
   */
  function removeMember(req: FastifyRequest, row: MemberRow, summary: string): { signedOut: string[]; stillTrusted: string[]; wallDisplays: string[] } {
    // Devices only they used stop being trusted with them.
    const theirs = devices.usedBy(row.id);
    const byCode = devices.addedByCode(row.id);
    // One added with a code and not collected yet has nobody on it and is not listed in Trusted devices: it ends.
    const ending: DeviceRow[] = [...theirs.filter((d) => !d.shared), ...byCode.filter((d) => !d.token_hash)];
    const kept = byCode.filter((d) => d.token_hash);
    const signedOut = deviceNames(ending);
    const stillTrusted = deviceNames([...theirs.filter((d) => d.shared), ...kept]);
    const n = signedOut.length;
    const note =
      (n ? `. ${n === 1 ? '1 phone or computer was' : `${n} phones or computers were`} signed out for good` : '') +
      (kept.length ? `. Added with a code by ${row.name} and still trusted: ${kept.length === 1 ? '1 phone' : `${kept.length} phones`}. Check Trusted devices` : '');
    activity(req, { action: 'member-removed', recordType: 'member', recordId: row.id, summary: `${summary}${note}` });
    // Before the row goes: areas that need to read it (a linked account to revoke) do so now.
    for (const listener of beforeRemovedListeners) {
      try {
        const done = listener(row.id);
        if (done && typeof (done as Promise<unknown>).then === 'function') (done as Promise<unknown>).catch(tidyFailed);
      } catch (err) {
        tidyFailed(err);
      }
    }
    const ids = [...sessionIds('member_id = ?', row.id), ...ending.flatMap((d) => sessionIds('device_id = ?', d.id))];
    let wallDisplays: string[] = [];
    db.transaction(() => {
      endLinksMadeBy(row.id);
      for (const d of ending) devices.revoke(d.id, req.auth?.memberId ?? null);
      // Deleting the person clears `decided_by`, so who set each wall display up is kept in words.
      wallDisplays = (
        db
          .prepare(
            `SELECT COALESCE(NULLIF(d.name, ''), l.name, 'Wall display') AS name FROM devices d LEFT JOIN display_links l ON l.id = d.display_link_id
             WHERE d.kind = 'display' AND d.status = 'approved' AND d.decided_by = ? ORDER BY d.approved_at`,
          )
          .all(row.id) as { name: string }[]
      ).map((d) => d.name);
      db.prepare(`UPDATE devices SET set_up_by_name = ? WHERE kind = 'display' AND status = 'approved' AND decided_by = ?`).run(row.name, row.id);
      for (const d of kept) db.prepare('UPDATE devices SET set_up_by_name = ? WHERE id = ?').run(row.name, d.id);
      db.prepare('DELETE FROM members WHERE id = ?').run(row.id);
    })();
    forgetMembers();
    app.bus.drop?.(ids);
    for (const listener of removedListeners) {
      try {
        listener(row.id);
      } catch (err) {
        tidyFailed(err);
      }
    }
    if (wallDisplays.length) tellAboutDisplays(row.name, wallDisplays);
    app.bus.publish('members');
    return { signedOut, stillTrusted, wallDisplays };
  }

  /** The admins who are left are asked to look at the wall displays a removed person set up. */
  function tellAboutDisplays(who: string, names: string[]): void {
    const admins = (q.members.all() as MemberRow[]).filter((m) => m.role === 'admin').map((m) => m.id);
    void app.services.notify
      ?.send({ kind: 'security', title: 'Check your wall displays', body: `These wall displays were set up by ${who}: ${names.join(', ')}. Check them in Trusted devices.`, url: '/settings/devices', memberIds: admins })
      .catch((err: unknown) => app.log.warn({ err }, 'could not send the wall display notification'));
  }

  /* Tidy-up: forget sessions that have run out and links nobody can use any more. */
  app.scheduler.every('auth-tidy', 6 * 3_600_000, () => {
    const now = Date.now();
    for (const s of db.prepare('SELECT * FROM sessions WHERE display_link_id IS NULL').all() as SessionRow[]) {
      if (!sessionLive(s, now)) endSession(s.id);
    }
    endSessions(`device_id IS NULL OR device_id NOT IN (SELECT id FROM devices WHERE status = 'approved')`);
    db.prepare(`UPDATE devices SET status = 'expired', pair_code_hash = NULL WHERE status = 'pending' AND expires_at < ?`).run(new Date(now).toISOString());
    // Request tokens nobody came back for (the browser's cookie lasts two days).
    db.prepare(`UPDATE devices SET request_hash = NULL WHERE status IN ('rejected', 'expired', 'revoked') AND COALESCE(decided_at, expires_at) < ?`).run(new Date(now - 3 * DAY).toISOString());
    db.prepare('DELETE FROM invites WHERE expires_at < ?').run(new Date(now - 7 * DAY).toISOString());
    // Devices turned down, expired or removed are listed for 30 days (Settings → Trusted devices); after 90 they go.
    db.prepare(`DELETE FROM devices WHERE status IN ('rejected', 'expired', 'revoked') AND COALESCE(decided_at, expires_at, requested_at) < ?`).run(new Date(now - 90 * DAY).toISOString());
  });
}

/**
 * A one-time link that signs a member in and makes them choose a new PIN: 24 hours for a reset link, 30 minutes
 * for a recovery link. Any earlier unused reset or recovery link for them stops working. Reset links come from
 * the admin route; recovery links only from `src/cli.ts reset-pin` (no web route can make one).
 * `madeBy` is the admin who asked for it: the link stops working if they stop being one.
 */
export function createResetLink(db: FastifyInstance['db'], memberId: ID, origin: string, kind: 'reset' | 'recovery' = 'reset', madeBy: ID | null = null): PinResetLink {
  // 16 random bytes (128 bits): long enough that nobody guesses one within its life.
  const code = randomToken(16);
  const expiresAt = new Date(Date.now() + (kind === 'recovery' ? RECOVERY_MINUTES * 60_000 : RESET_HOURS * 3_600_000)).toISOString();
  db.transaction(() => {
    db.prepare(`UPDATE invites SET used_at = ? WHERE member_id = ? AND kind IN ('reset', 'recovery') AND used_at IS NULL`).run(nowIso(), memberId);
    db.prepare(`INSERT INTO invites (code, member_id, expires_at, kind, created_by) VALUES (?, ?, ?, ?, ?)`).run(storedCode(code), memberId, expiresAt, kind, madeBy);
  })();
  return { code, url: `${origin}/join?code=${code}`, expiresAt };
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Core auth's own state (step-up tokens). */
    homewickAuth: AuthInternals;
  }
  interface FastifyRequest {
    /** The step-up this request has already used up (a change on a look-only display). */
    homewickStepUp: StepUpEntry | null;
  }
}
