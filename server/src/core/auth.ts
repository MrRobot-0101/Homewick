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
} from '@hearth/shared';
import type { AuthContext, Migration } from './types.js';
import { badRequest, forbidden, httpError, newId, notFound, nowIso, originOf, parse } from './util.js';
import { moduleForPath } from './modules.js';
import { demoGuide, demoPerson } from './demo-household.js';
import { cleanDisplayConfig, DEFAULT_DISPLAY_CONFIG, describeDevice, effectiveDisplay, type DisplayAccess } from './devices.js';
import { readLayouts } from './layouts.js';

export const COOKIE = 'hearth_session';
/** A phone or browser that has not been used for this long is signed out. */
export const SESSION_IDLE_DAYS = 60;
/** …and every sign-in ends after this long, used or not. */
export const SESSION_MAX_DAYS = 365;
/** Wall displays follow their display link; their cookie is renewed so the browser keeps it. */
const DISPLAY_COOKIE_DAYS = 395;
const INVITE_HOURS = 72;
/** A PIN reset link lasts this long, once. */
export const RESET_HOURS = 24;
/** A step-up token is good for one request within this long. */
export const STEP_UP_MS = 2 * 60_000;
export const STEP_UP_HEADER = 'x-hearth-step-up';
/** Areas that are for grown-ups only, all of them (see "Privacy rules" in docs/ARCHITECTURE.md). */
const ADULT_AREAS: ReadonlySet<ModuleKey> = new Set<ModuleKey>(['money', 'vehicles', 'renewals']);
const DAY = 86_400_000;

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
];

interface MemberRow {
  id: string;
  name: string;
  color: string;
  avatar: string;
  role: Role;
  birthday: string | null;
  pin_hash: string | null;
  created_at: string;
}

interface SessionRow {
  id: string;
  token_hash: string;
  role: SessionRole;
  member_id: string | null;
  display_link_id: string | null;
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
  kind: 'invite' | 'reset';
}

const toMember = (r: MemberRow): Member => ({
  id: r.id,
  name: r.name,
  color: r.color,
  avatar: r.avatar,
  role: r.role,
  birthday: r.birthday,
  hasPin: Boolean(r.pin_hash),
  createdAt: r.created_at,
});

export const MEMBER_COLORS = ['#D9603B', '#2F7F86', '#8A5CB8', '#C2912B', '#3E8E5A', '#C74B7A', '#4A6FC4', '#7A6A58'];
const AVATARS = ['🦊', '🐻', '🦉', '🐙', '🦁', '🐼', '🦄', '🐢'];

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pin, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}
export function verifyPin(pin: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pin, Buffer.from(saltHex, 'hex'), 32);
  const want = Buffer.from(hashHex, 'hex');
  return want.length === hash.length && crypto.timingSafeEqual(hash, want);
}

/* ───────────────────────────── PIN rules ───────────────────────────── */

/** The PINs people pick most, beyond the repeats and runs caught below. */
const COMMON_PINS = new Set([
  '1212', '1004', '2000', '6969', '1122', '1313', '2001', '1010', '2580', '0852', '1379', '1590', '5683', '7410', '1998', '1999',
  '2020', '2021', '2022', '2023', '2024', '2025', '2026', '0007', '1007', '4545', '1984', '2468', '1357', '9731', '8520',
  '121212', '112233', '123123', '159753', '147258', '123321', '696969', '102030', '101010', '131313', '789456', '147852', '258369',
  '12341234', '11223344', '12121212', '87654321', '13579135',
]);

/** Repeats (1111), runs up or down (1234, 9876, 8901) and repeated pairs (1212, 123123) are easy to guess. */
export function isWeakPin(pin: string): boolean {
  if (COMMON_PINS.has(pin)) return true;
  if (/^(\d)\1+$/.test(pin)) return true;
  const digits = [...pin].map(Number);
  const steps = new Set(digits.slice(1).map((d, i) => (d - digits[i]! + 10) % 10));
  if (steps.size === 1 && (steps.has(1) || steps.has(9))) return true;
  for (const size of [1, 2, 3, 4]) {
    if (pin.length % size === 0 && pin.length / size >= 2 && pin === pin.slice(0, size).repeat(pin.length / size)) return true;
  }
  return false;
}

const pinSchema = z.string().regex(/^\d{4,8}$/, 'PIN must be 4–8 digits');

/** Grown-ups (and, when the household asks, children) must have a PIN. */
function pinRequiredFor(app: FastifyInstance, role: Role): boolean {
  return role !== 'child' || app.settings.get().security?.childPinsRequired === true;
}

/** Throws unless the PIN is acceptable for someone with this role. */
function checkPinStrength(pin: string, role: Role): void {
  if (role !== 'child' && isWeakPin(pin)) {
    throw httpError(400, 'weak_pin', 'That PIN is too easy to guess. Avoid repeats like 1111, runs like 1234 and patterns like 2580.');
  }
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const memberInput = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  avatar: z.string().min(1).max(16).optional(),
  role: z.enum(['admin', 'adult', 'child']).optional(),
  birthday: dateSchema.nullable().optional(),
  pin: pinSchema.nullable().optional(),
});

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
}

/** Who is doing a sensitive action (see "Step-up" in docs/ARCHITECTURE.md). */
export interface StepUpIdentity {
  memberId: ID;
  role: Role;
  name: string;
  /** True when it was done on a wall display after entering a PIN. */
  viaDisplay: boolean;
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
  if (req.hearthDisplay && !req.hearthDisplay.config.allowStepUp) {
    throw httpError(403, 'step_up_off', 'This can’t be done on this display. Use your phone instead.');
  }
  const raw = req.headers[STEP_UP_HEADER];
  const token = Array.isArray(raw) ? raw[0] : raw;
  const store = app.hearthAuth.stepUps;
  const key = token ? sha256(token) : '';
  const entry = key ? store.get(key) : undefined;
  if (!entry || entry.sessionId !== auth.sessionId || entry.expiresAt < Date.now()) {
    if (entry && entry.expiresAt < Date.now()) store.delete(key);
    throw httpError(403, 'step_up_required', 'Choose who you are and enter your PIN to do this.');
  }
  if (consume) store.delete(key);
  const row = app.db.prepare('SELECT * FROM members WHERE id = ?').get(entry.memberId) as MemberRow | undefined;
  if (!row || !row.pin_hash) throw httpError(403, 'step_up_required', 'Choose who you are and enter your PIN to do this.');
  if (opts.adult && row.role === 'child') throw forbidden(`Only a grown-up can do that, ${row.name}.`);
  return { memberId: row.id, role: row.role, name: row.name, viaDisplay: true };
}

/**
 * Who is doing this sensitive action? On a phone or browser: the signed-in member. On a wall display:
 * the member whose step-up token came with the request in `X-Hearth-Step-Up` — used up by this call,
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

/* ───────────────────────────── Routes and guard ───────────────────────────── */

export function registerAuth(app: FastifyInstance): void {
  const db = app.db;
  const q = {
    members: db.prepare('SELECT * FROM members ORDER BY created_at'),
    member: db.prepare('SELECT * FROM members WHERE id = ?'),
    insertMember: db.prepare(
      'INSERT INTO members (id, name, color, avatar, role, birthday, pin_hash, created_at) VALUES (@id, @name, @color, @avatar, @role, @birthday, @pin_hash, @created_at)',
    ),
    setPin: db.prepare('UPDATE members SET pin_hash = ? WHERE id = ?'),
    session: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    sessionById: db.prepare('SELECT * FROM sessions WHERE id = ?'),
    insertSession: db.prepare(
      'INSERT INTO sessions (id, token_hash, role, member_id, display_link_id, user_agent, ip, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ),
    touchSession: db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ?, ip = ? WHERE id = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    displayLink: db.prepare('SELECT id, name, config FROM display_links WHERE id = ?'),
  };

  const internals: AuthInternals = { stepUps: new Map() };
  app.decorate('hearthAuth', internals);

  const memberRow = (id: string) => q.member.get(id) as MemberRow | undefined;
  const allMembers = () => (q.members.all() as MemberRow[]).map(toMember);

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

  function createMember(input: z.infer<typeof memberInput>, fallbackRole: Role): Member {
    const count = (db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n;
    const role = input.role ?? fallbackRole;
    if (input.pin) checkPinStrength(input.pin, role);
    const row: MemberRow = {
      id: newId(),
      name: input.name,
      color: input.color ?? MEMBER_COLORS[count % MEMBER_COLORS.length],
      avatar: input.avatar ?? AVATARS[count % AVATARS.length],
      role,
      birthday: input.birthday ?? null,
      pin_hash: input.pin ? hashPin(input.pin) : null,
      created_at: nowIso(),
    };
    q.insertMember.run(row);
    return toMember(row);
  }

  /** When a member session stops being valid if left alone. */
  const memberExpiry = (createdAt: string, lastSeen: number) => new Date(Math.min(lastSeen + SESSION_IDLE_DAYS * DAY, Date.parse(createdAt) + SESSION_MAX_DAYS * DAY));

  function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string, expires: Date): void {
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https', expires });
  }

  function startSession(req: FastifyRequest, reply: FastifyReply, role: SessionRole, memberId: string | null, displayLinkId: string | null = null): void {
    // Changing who is signed in on this browser ends the session it had.
    if (req.auth) q.deleteSession.run(req.auth.sessionId);
    const token = randomToken();
    const now = new Date();
    const createdAt = now.toISOString();
    const expires = displayLinkId ? new Date(now.getTime() + DISPLAY_COOKIE_DAYS * DAY) : memberExpiry(createdAt, now.getTime());
    q.insertSession.run(
      newId(),
      sha256(token),
      role,
      memberId,
      displayLinkId,
      String(req.headers['user-agent'] ?? '').slice(0, 300),
      String(req.ip ?? '').slice(0, 64),
      createdAt,
      createdAt,
      expires.toISOString(),
    );
    setSessionCookie(req, reply, token, displayLinkId ? expires : new Date(Date.parse(createdAt) + SESSION_MAX_DAYS * DAY));
  }

  /** Is this session still good? Member sessions slide; display sessions follow their link. */
  const sessionLive = (s: SessionRow, now = Date.now()): boolean => {
    if (s.display_link_id) return true;
    return now < memberExpiry(s.created_at, Date.parse(s.last_seen_at)).getTime();
  };

  function resolve(req: FastifyRequest, reply: FastifyReply): AuthContext | null {
    // A reverse proxy in front of Hearth may use the Authorization header for its own purposes,
    // so a bearer token that is not one of ours falls back to the session cookie instead of failing.
    const lookup = (token: string | undefined): SessionRow | null => {
      if (!token) return null;
      const row = q.session.get(sha256(token)) as SessionRow | undefined;
      if (!row) return null;
      if (!sessionLive(row)) {
        q.deleteSession.run(row.id);
        return null;
      }
      return row;
    };
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    let s = lookup(bearer);
    let fromCookie = false;
    if (!s) {
      s = lookup(req.cookies[COOKIE]);
      fromCookie = Boolean(s);
    }
    if (!s) return null;
    if (Date.now() - Date.parse(s.last_seen_at) > 3_600_000) {
      const now = Date.now();
      const expires = s.display_link_id ? new Date(now + DISPLAY_COOKIE_DAYS * DAY) : memberExpiry(s.created_at, now);
      q.touchSession.run(new Date(now).toISOString(), expires.toISOString(), String(req.ip ?? '').slice(0, 64), s.id);
      // Keep a wall display's cookie fresh so the browser never drops it.
      if (fromCookie && s.display_link_id) setSessionCookie(req, reply, req.cookies[COOKIE]!, expires);
    }
    if (s.role === 'display') {
      const link = s.display_link_id ? (q.displayLink.get(s.display_link_id) as { id: string; name: string; config: string } | undefined) : undefined;
      if (!link) {
        q.deleteSession.run(s.id);
        return null;
      }
      req.hearthDisplay = { id: link.id, name: link.name, config: parseConfig(link.config) };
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

  /* ─────────────── Global guard for /api and /media ─────────────── */
  app.decorateRequest('auth', null);
  app.decorateRequest('hearthDisplay', null);
  app.addHook('onRequest', async (req, reply) => {
    req.auth = resolve(req, reply);
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') && !path.startsWith('/media/')) return;
    const cfg = req.routeOptions.config ?? {};
    if (cfg.public) return;
    if (!req.auth) throw httpError(401, 'unauthenticated', 'Please sign in');
    const { role } = req.auth;
    if (cfg.admin && role !== 'admin') throw forbidden('Only a family admin can do that');
    if (cfg.adult && role !== 'admin' && role !== 'adult') throw forbidden('Only a grown-up can do that');
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    // The grown-ups-only areas refuse children and wall displays on every route, whatever the route itself says.
    const area = moduleForPath(path);
    if ((role === 'child' || role === 'display') && area && ADULT_AREAS.has(area)) throw forbidden('Only a grown-up can do that');
    if (role === 'display') {
      if (write && !cfg.displayWritable) throw forbidden('The wall display is read-only here');
      const d = req.hearthDisplay;
      if (d && area && d.config.areas !== null && !d.config.areas.includes(area)) {
        throw httpError(403, 'display_area_off', 'This display isn’t set up to show that');
      }
      // A look-only display still lets someone who has entered their PIN act (the route checks the token).
      if (d && write && !d.config.allowTicks && path !== '/api/auth/step-up' && path !== '/api/auth/logout' && !peekStepUp(req)) {
        throw httpError(403, 'display_look_only', 'This display is set to look only');
      }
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
    const d = req.hearthDisplay;
    return {
      role: auth.role,
      member: row ? toMember(row) : null,
      ...(mustSetPin(auth) && { mustSetPin: true }),
      ...(auth.role === 'display' && d && { display: { id: d.id, name: d.name } }),
    };
  }

  /* ───────────────────────────── Wrong-PIN limits ───────────────────────────── */

  // Per member: 5 misses in 15 minutes lock that person for 1 minute, then 2, 4, 8… up to an hour.
  const perMember = new Limiter(5, 15 * 60_000, 60_000, 60 * 60_000);
  // Per client address, across everyone: 15 misses in 15 minutes lock it for 5 minutes, doubling up to a day.
  const perClient = new Limiter(15, 15 * 60_000, 5 * 60_000, DAY);

  /** Check a PIN with the limits applied. Throws 429 while locked and 401 for a wrong PIN. */
  function checkPin(req: FastifyRequest, row: MemberRow, pin: string | undefined, what = 'sign-in'): void {
    const ipKey = `ip:${req.ip}`;
    const waitMember = perMember.lockedFor(row.id);
    const waitClient = perClient.lockedFor(ipKey);
    const wait = Math.max(waitMember, waitClient);
    if (wait > 0) throw httpError(429, 'locked', `Too many wrong PINs. Try again in ${waitText(wait)}.`);
    if (pin && row.pin_hash && verifyPin(pin, row.pin_hash)) {
      perMember.succeed(row.id);
      perClient.succeed(ipKey, false);
      return;
    }
    const lockedMember = perMember.fail(row.id);
    const lockedClient = perClient.fail(ipKey);
    activity(req, {
      action: 'pin-failed',
      recordType: 'member',
      recordId: row.id,
      summary: `Wrong PIN for ${row.name} (${what}) on ${deviceOf(req)}`,
    });
    const locked = Math.max(lockedMember, lockedClient);
    if (locked > 0) {
      activity(req, {
        action: 'locked',
        recordType: 'member',
        recordId: row.id,
        summary: lockedMember
          ? `${row.name}'s sign-in was paused for ${waitText(locked)} after too many wrong PINs`
          : `Sign-in from one device was paused for ${waitText(locked)} after too many wrong PINs`,
      });
      throw httpError(429, 'locked', `Too many wrong PINs. Try again in ${waitText(locked)}.`);
    }
    throw httpError(401, 'wrong_pin', 'That PIN is not right');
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

  /* ───────────────────────────── Routes ───────────────────────────── */

  app.get('/api/auth/status', { config: { public: true } }, async (req): Promise<AuthStatus> => {
    const done = setupComplete();
    return {
      setupComplete: done,
      householdName: app.settings.get().householdName,
      appearance: app.settings.get().appearance,
      session: sessionOf(req),
      members: (q.members.all() as MemberRow[]).map((r) => ({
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
        timezone: z.string().max(60).optional(),
      }),
      req.body,
    );
    const member = createMember({ ...body.member, role: 'admin' }, 'admin');
    app.settings.patch({
      householdName: body.householdName,
      ...(body.locationName !== undefined && { locationName: body.locationName }),
      ...(body.latitude !== undefined && { latitude: body.latitude }),
      ...(body.longitude !== undefined && { longitude: body.longitude }),
      ...(body.postcode !== undefined && { postcode: body.postcode }),
      ...(body.timezone && { timezone: body.timezone }),
    });
    startSession(req, reply, 'admin', member.id);
    return { role: 'admin', member };
  });

  app.post('/api/auth/login', { config: { public: true } }, async (req, reply): Promise<Session> => {
    const body = parse(z.object({ memberId: z.string().max(60), pin: z.string().max(12).optional() }), req.body);
    const row = memberRow(body.memberId);
    if (!row) throw notFound('No such family member');
    if (row.pin_hash) checkPin(req, row, body.pin);
    else if (pinRequiredFor(app, row.role)) {
      throw httpError(403, 'pin_not_set', `${row.name} needs a PIN before signing in here. Ask a family admin for a sign-in link.`);
    }
    startSession(req, reply, row.role, row.id);
    activity(req, { action: 'signed-in', recordType: 'member', recordId: row.id, summary: `${row.name} signed in on ${deviceOf(req)}`, memberId: row.id });
    return { role: row.role, member: toMember(row) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.auth) q.deleteSession.run(req.auth.sessionId);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  /* Step-up: someone identifies themselves on a wall display for one sensitive action. */
  app.post('/api/auth/step-up', { config: { displayWritable: true } }, async (req): Promise<StepUpGrant> => {
    const body = parse(z.object({ memberId: z.string().max(60), pin: z.string().max(12) }), req.body);
    if (req.hearthDisplay && !req.hearthDisplay.config.allowStepUp) {
      throw httpError(403, 'step_up_off', 'This can’t be done on this display. Use your phone instead.');
    }
    const row = memberRow(body.memberId);
    if (!row) throw notFound('No such family member');
    if (!row.pin_hash) throw httpError(403, 'pin_not_set', `${row.name} needs to set a PIN first (on their phone, in Settings → Profile).`);
    checkPin(req, row, body.pin, 'confirming an action');
    const token = randomToken(24);
    const expiresAt = Date.now() + STEP_UP_MS;
    const store = internals.stepUps;
    for (const [k, v] of store) if (v.expiresAt < Date.now()) store.delete(k);
    store.set(sha256(token), { sessionId: req.auth!.sessionId, memberId: row.id, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString(), member: { id: row.id, name: row.name, role: row.role } };
  });

  /* Invites: an admin makes a link/QR; the new phone opens it and is signed in. */
  app.post('/api/auth/invites', { config: { admin: true } }, async (req): Promise<Invite> => {
    const body = parse(z.object({ memberId: z.string().nullable().optional() }), req.body ?? {});
    if (body.memberId && !memberRow(body.memberId)) throw notFound('No such family member');
    const code = randomToken(9);
    const expiresAt = new Date(Date.now() + INVITE_HOURS * 3_600_000).toISOString();
    db.prepare('INSERT INTO invites (code, member_id, expires_at) VALUES (?, ?, ?)').run(code, body.memberId ?? null, expiresAt);
    return { code, url: `${originOf(req)}/join?code=${code}`, memberId: body.memberId ?? null, expiresAt };
  });

  const liveInvite = (code: string): InviteRow => {
    const inv = db.prepare('SELECT * FROM invites WHERE code = ?').get(code) as InviteRow | undefined;
    if (!inv || inv.used_at || inv.expires_at < nowIso()) throw httpError(410, 'invite_expired', 'This link has expired or was already used. Ask a family admin for a new one.');
    return inv;
  };

  /** What the join page must ask for: a new PIN, their existing PIN, or an optional one. */
  const pinAsk = (inv: InviteRow, row: MemberRow | undefined): 'new' | 'existing' | 'optional' => {
    if (!row) return 'optional';
    if (inv.kind === 'reset') return 'new';
    if (row.pin_hash) return 'existing';
    return pinRequiredFor(app, row.role) ? 'new' : 'optional';
  };

  app.get<{ Params: { code: string } }>('/api/auth/invites/:code', { config: { public: true } }, async (req) => {
    const inv = liveInvite(req.params.code);
    const row = inv.member_id ? memberRow(inv.member_id) : undefined;
    return {
      householdName: app.settings.get().householdName,
      kind: inv.kind,
      pin: pinAsk(inv, row),
      childPinsRequired: app.settings.get().security?.childPinsRequired === true,
      member: row ? { id: row.id, name: row.name, color: row.color, avatar: row.avatar, hasPin: Boolean(row.pin_hash), role: row.role } : null,
    };
  });

  app.post('/api/auth/join', { config: { public: true } }, async (req, reply): Promise<Session> => {
    const body = parse(z.object({ code: z.string().max(40), member: memberInput.optional(), pin: pinSchema.optional() }), req.body);
    const inv = liveInvite(body.code);
    let member: Member;
    if (inv.member_id) {
      const row = memberRow(inv.member_id);
      if (!row) throw httpError(410, 'invite_expired', 'This link has expired or was already used. Ask a family admin for a new one.');
      const ask = pinAsk(inv, row);
      if (ask === 'existing') {
        if (!body.pin) throw httpError(400, 'pin_needed', `Enter ${row.name}'s PIN`);
        checkPin(req, row, body.pin);
      } else if (ask === 'new' || body.pin) {
        if (!body.pin) throw httpError(400, 'pin_needed', 'Choose a PIN (4 to 8 digits)');
        checkPinStrength(body.pin, row.role);
        q.setPin.run(hashPin(body.pin), row.id);
      }
      if (inv.kind === 'reset') {
        // A reset is for a forgotten or exposed PIN: every other device signed in as them is signed out.
        db.prepare('DELETE FROM sessions WHERE member_id = ?').run(row.id);
        activity(req, { action: 'pin-reset', recordType: 'member', recordId: row.id, summary: `${row.name} chose a new PIN with a reset link`, memberId: row.id });
      } else if (ask === 'new') {
        activity(req, { action: 'pin-set', recordType: 'member', recordId: row.id, summary: `${row.name} set their PIN`, memberId: row.id });
      }
      member = app.getMember(row.id);
    } else {
      if (!body.member) throw badRequest('Tell us who is joining');
      // Invited people can never make themselves admin.
      const role: Role = body.member.role === 'child' ? 'child' : 'adult';
      const pin = body.pin ?? body.member.pin ?? undefined;
      if (!pin && pinRequiredFor(app, role)) throw httpError(400, 'pin_needed', 'Choose a PIN (4 to 8 digits)');
      member = createMember({ ...body.member, role, pin: pin ?? null }, 'adult');
    }
    // Used up only once everything above has worked, so a weak PIN can be tried again with the same link.
    db.prepare('UPDATE invites SET used_at = ? WHERE code = ?').run(nowIso(), inv.code);
    startSession(req, reply, member.role, member.id);
    activity(req, { action: 'signed-in', recordType: 'member', recordId: member.id, summary: `${member.name} signed in on ${deviceOf(req)} with a link`, memberId: member.id });
    app.bus.publish('members');
    return { role: member.role, member };
  });

  /* PIN reset: an admin makes a one-time link (24 hours) that lets someone choose a new PIN. */
  app.post<{ Params: { id: string } }>('/api/members/:id/reset-pin', { config: { admin: true } }, async (req): Promise<PinResetLink> => {
    const row = memberRow(req.params.id);
    if (!row) throw notFound('No such family member');
    keepDemoPerson(row, 'PIN');
    const link = createResetLink(db, row.id, originOf(req));
    activity(req, { action: 'pin-reset-link', recordType: 'member', recordId: row.id, summary: `A PIN reset link was made for ${row.name}` });
    return link;
  });

  /* ───────────────────────────── Devices ───────────────────────────── */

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
    return rows.filter((r) => sessionLive(r)).map((r) => toDevice(r, auth.sessionId));
  });

  app.delete<{ Params: { id: string } }>('/api/auth/devices/:id', async (req, reply) => {
    const auth = req.auth!;
    if (auth.role === 'display') throw forbidden('A wall display cannot sign devices out');
    const s = q.sessionById.get(req.params.id) as SessionRow | undefined;
    if (!s || (auth.role !== 'admin' && s.member_id !== auth.memberId)) throw notFound('No such device');
    q.deleteSession.run(s.id);
    if (s.id === auth.sessionId) reply.clearCookie(COOKIE, { path: '/' });
    const owner = s.member_id ? memberRow(s.member_id) : undefined;
    const label = s.display_link_id ? 'a wall display' : `${owner ? `${owner.name}'s ` : ''}${describeDevice(s.user_agent).device}`;
    activity(req, { action: 'signed-out-device', recordType: 'session', recordId: s.id, summary: `${label} was signed out` });
    app.bus.publish('members');
    return { ok: true };
  });

  app.post('/api/auth/devices/sign-out-others', async (req) => {
    const auth = req.auth!;
    if (!auth.memberId) throw forbidden('A wall display cannot sign devices out');
    const n = db.prepare('DELETE FROM sessions WHERE member_id = ? AND id != ?').run(auth.memberId, auth.sessionId).changes;
    if (n) activity(req, { action: 'signed-out-others', recordType: 'member', recordId: auth.memberId, summary: `${memberRow(auth.memberId)?.name ?? 'Someone'} signed out ${n} other device${n === 1 ? '' : 's'}` });
    app.bus.publish('members');
    return { ok: true, signedOut: n };
  });

  /* ───────────────────────────── Wall displays ───────────────────────────── */

  const configSchema = z
    .object({
      panels: z.array(z.string()).max(30).nullable(),
      layoutId: z.string().max(40).nullable(),
      pinnedListIds: z.array(z.string().max(40)).max(20).nullable(),
      areas: z.array(z.string()).max(30).nullable(),
      allowTicks: z.boolean(),
      allowStepUp: z.boolean(),
      // Unknown values are cleaned to null ("follow the household") by cleanDisplayConfig.
      palette: z.string().max(40).nullable(),
      theme: z.string().max(10).nullable(),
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
  const toLink = (r: LinkRow, url = ''): DisplayLink => ({
    id: r.id,
    name: r.name,
    url,
    createdAt: r.created_at,
    config: parseConfig(r.config),
    lastSeenAt: r.last_seen,
    sessions: r.n,
  });

  app.get('/api/auth/display-links', { config: { admin: true } }, async () => listLinks().map((r) => toLink(r)));

  app.post('/api/auth/display-links', { config: { admin: true } }, async (req): Promise<DisplayLink> => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(40).default('Wall display'), config: configSchema.optional() }), req.body ?? {});
    const key = randomToken(24);
    const config = cleanDisplayConfig(body.config ?? {});
    const row = { id: newId(), name: body.name, created_at: nowIso() };
    db.prepare('INSERT INTO display_links (id, name, key_hash, created_at, config) VALUES (?, ?, ?, ?, ?)').run(row.id, row.name, sha256(key), row.created_at, JSON.stringify(config));
    activity(req, { action: 'display-link-created', recordType: 'display', recordId: row.id, summary: `A wall display link "${row.name}" was made` });
    return { id: row.id, name: row.name, url: `${originOf(req)}/api/auth/display-login?key=${key}`, createdAt: row.created_at, config, lastSeenAt: null, sessions: 0 };
  });

  app.patch<{ Params: { id: string } }>('/api/auth/display-links/:id', { config: { admin: true } }, async (req): Promise<DisplayLink> => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(40).optional(), config: configSchema.optional() }), req.body ?? {});
    const current = db.prepare('SELECT * FROM display_links WHERE id = ?').get(req.params.id) as { id: string; name: string; config: string } | undefined;
    if (!current) throw notFound('No such display');
    const config = body.config ? cleanDisplayConfig(body.config, parseConfig(current.config)) : parseConfig(current.config);
    db.prepare('UPDATE display_links SET name = ?, config = ? WHERE id = ?').run(body.name ?? current.name, JSON.stringify(config), current.id);
    app.bus.publish('settings');
    return toLink(listLinks().find((r) => r.id === current.id)!);
  });

  app.delete<{ Params: { id: string } }>('/api/auth/display-links/:id', { config: { admin: true } }, async (req) => {
    const link = db.prepare('SELECT name FROM display_links WHERE id = ?').get(req.params.id) as { name: string } | undefined;
    db.prepare('DELETE FROM sessions WHERE display_link_id = ?').run(req.params.id);
    db.prepare('DELETE FROM display_links WHERE id = ?').run(req.params.id);
    if (link) activity(req, { action: 'display-link-removed', recordType: 'display', recordId: req.params.id, summary: `The wall display "${link.name}" was signed out and its link removed` });
    return { ok: true };
  });

  app.get('/api/auth/display', async (req): Promise<DisplayInfo> => {
    const d: DisplayAccess | null = req.auth?.role === 'display' ? req.hearthDisplay : null;
    if (!d) throw forbidden('Only a wall display can ask this');
    return effectiveDisplay(d, app.settings.get(), readLayouts(db));
  });

  app.get<{ Querystring: { key?: string } }>('/api/auth/display-login', { config: { public: true } }, async (req, reply) => {
    const link = req.query.key
      ? (db.prepare('SELECT id, name FROM display_links WHERE key_hash = ?').get(sha256(req.query.key)) as { id: string; name: string } | undefined)
      : undefined;
    if (!link) throw httpError(401, 'bad_display_key', 'This display link is no longer valid');
    startSession(req, reply, 'display', null, link.id);
    activity(req, { action: 'display-paired', recordType: 'display', recordId: link.id, summary: `The wall display "${link.name}" was opened on ${deviceOf(req)}`, memberId: null });
    return reply.redirect('/display');
  });

  /* ───────────────────────────── Members ───────────────────────────── */

  app.get('/api/members', async () => allMembers());

  app.post('/api/members', { config: { admin: true } }, async (req): Promise<Member> => {
    const member = createMember(parse(memberInput, req.body), 'adult');
    app.bus.publish('members');
    return member;
  });

  app.patch<{ Params: { id: string } }>('/api/members/:id', async (req): Promise<Member> => {
    const row = memberRow(req.params.id);
    if (!row) throw notFound('No such family member');
    const auth = req.auth!;
    const isAdmin = auth.role === 'admin';
    const self = auth.memberId === row.id;
    if (!isAdmin && !self) throw forbidden('You can only edit your own profile');
    const body = parse(memberInput.partial().extend({ currentPin: z.string().max(12).optional() }), req.body);
    if (body.pin !== undefined) keepDemoPerson(row, 'PIN');
    if (body.name !== undefined && body.name !== row.name) keepDemoPerson(row, 'name');
    if (body.role && body.role !== row.role) keepDemoPerson(row, 'role');
    if (body.role && body.role !== row.role) {
      if (!isAdmin) throw forbidden('Only an admin can change roles');
      if (row.role === 'admin' && adminCount() <= 1) throw badRequest('There has to be at least one admin');
    }
    const role = body.role ?? row.role;
    let pinHash = row.pin_hash;
    let pinChange: 'set' | 'changed' | 'removed' | null = null;
    if (body.pin !== undefined) {
      if (body.pin === null) {
        if (!row.pin_hash) {
          /* nothing to remove */
        } else if (pinRequiredFor(app, role)) {
          throw httpError(400, 'pin_needed', role === 'child' ? 'Children need a PIN in this household' : 'Grown-ups need a PIN');
        } else {
          pinHash = null;
          pinChange = 'removed';
        }
      } else {
        checkPinStrength(body.pin, role);
        if (row.pin_hash && self) {
          // Changing your own PIN needs the old one, so a borrowed phone cannot lock someone out.
          if (!body.currentPin) throw httpError(400, 'current_pin_needed', 'Enter your current PIN to change it');
          checkPin(req, row, body.currentPin, 'changing PIN');
        } else if (row.pin_hash && !self && row.role !== 'child') {
          // An admin cannot quietly change another grown-up's PIN: they send a reset link instead.
          throw httpError(403, 'use_reset_link', `Send ${row.name} a PIN reset link instead, so they choose their own PIN.`);
        }
        pinHash = hashPin(body.pin);
        pinChange = row.pin_hash ? 'changed' : 'set';
      }
    }
    // (A child made a grown-up without a PIN keeps their sessions, but must set a PIN before changing anything.)
    db.prepare('UPDATE members SET name = ?, color = ?, avatar = ?, role = ?, birthday = ?, pin_hash = ? WHERE id = ?').run(
      body.name ?? row.name,
      body.color ?? row.color,
      body.avatar ?? row.avatar,
      role,
      body.birthday === undefined ? row.birthday : body.birthday,
      pinHash,
      row.id,
    );
    if (body.role && body.role !== row.role) db.prepare('UPDATE sessions SET role = ? WHERE member_id = ?').run(body.role, row.id);
    if (pinChange) {
      const who = self ? `${row.name} ${pinChange === 'removed' ? 'removed their PIN' : pinChange === 'set' ? 'set their PIN' : 'changed their PIN'}` : `${row.name}'s PIN was ${pinChange === 'removed' ? 'removed' : 'set'} by an admin`;
      activity(req, { action: `pin-${pinChange}`, recordType: 'member', recordId: row.id, summary: who });
    }
    app.bus.publish('members');
    return app.getMember(row.id);
  });

  const removedListeners: ((memberId: string) => void)[] = [];
  const beforeRemovedListeners: ((memberId: string) => void | Promise<unknown>)[] = [];
  app.services.members = {
    onRemoved: (listener) => void removedListeners.push(listener),
    beforeRemoved: (listener) => void beforeRemovedListeners.push(listener),
  };
  const tidyFailed = (err: unknown) => app.log.error({ err }, 'An area could not tidy up after a family member was removed');

  const adminCount = () => (db.prepare(`SELECT COUNT(*) AS n FROM members WHERE role = 'admin'`).get() as { n: number }).n;

  app.delete<{ Params: { id: string } }>('/api/members/:id', { config: { admin: true } }, async (req) => {
    const row = memberRow(req.params.id);
    if (!row) throw notFound('No such family member');
    keepDemoPerson(row, 'membership');
    if (row.role === 'admin' && adminCount() <= 1) throw badRequest('There has to be at least one admin');
    // Before the row goes: areas that need to read it (a linked account to revoke) do so now.
    for (const listener of beforeRemovedListeners) {
      try {
        const done = listener(row.id);
        if (done && typeof (done as Promise<unknown>).then === 'function') (done as Promise<unknown>).catch(tidyFailed);
      } catch (err) {
        tidyFailed(err);
      }
    }
    db.prepare('DELETE FROM members WHERE id = ?').run(row.id);
    for (const listener of removedListeners) {
      try {
        listener(row.id);
      } catch (err) {
        tidyFailed(err);
      }
    }
    app.bus.publish('members');
    return { ok: true };
  });

  /* Tidy-up: forget sessions that have run out and links nobody can use any more. */
  app.scheduler.every('auth-tidy', 6 * 3_600_000, () => {
    const now = Date.now();
    for (const s of db.prepare('SELECT * FROM sessions WHERE display_link_id IS NULL').all() as SessionRow[]) {
      if (!sessionLive(s, now)) q.deleteSession.run(s.id);
    }
    db.prepare('DELETE FROM invites WHERE expires_at < ?').run(new Date(now - 7 * DAY).toISOString());
  });
}

/**
 * A one-time link (24 hours) that signs a member in and makes them choose a new PIN.
 * Any earlier unused reset link for them stops working. Used by the admin route and by `src/cli.ts reset-pin`.
 */
export function createResetLink(db: FastifyInstance['db'], memberId: ID, origin: string): PinResetLink {
  const code = randomToken(12);
  const expiresAt = new Date(Date.now() + RESET_HOURS * 3_600_000).toISOString();
  db.transaction(() => {
    db.prepare(`UPDATE invites SET used_at = ? WHERE member_id = ? AND kind = 'reset' AND used_at IS NULL`).run(nowIso(), memberId);
    db.prepare(`INSERT INTO invites (code, member_id, expires_at, kind) VALUES (?, ?, ?, 'reset')`).run(code, memberId, expiresAt);
  })();
  return { code, url: `${origin}/join?code=${code}`, expiresAt };
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Core auth's own state (step-up tokens). */
    hearthAuth: AuthInternals;
  }
}
