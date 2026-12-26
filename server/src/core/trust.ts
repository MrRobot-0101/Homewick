/**
 * Trusted devices: a household's address never grants access by itself.
 *
 * Every browser, phone app and wall display must be approved by a parent (a family admin, after entering
 * their PIN) before it may sign anyone in or see anything about the household. An approved device holds a
 * random credential in an HttpOnly cookie (`hearth_device`); the server keeps only its SHA-256 hash and the
 * device's status, so revoking it takes effect on the next request. Sessions are bound to the device they
 * started on: a session cookie copied to another browser does not work there.
 *
 * How a device asks (see "Trusted devices" in docs/SECURITY.md):
 *   - a pairing code it shows, which a parent types in on their own trusted device (phones and wall displays);
 *   - signing in with a family member's name and PIN, after which the admins are asked to approve it;
 *   - an invite or PIN reset link from an admin, after which the admins are asked to approve it;
 *   - an old wall display link, after which the admins are asked to approve it.
 * Only the first-run setup and a recovery link printed by the server's command line approve a device
 * without a parent on another device: both prove control of the server, not knowledge of its address.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DEFAULT_DISPLAY_PLACE, type DeviceRequestResult, type DeviceRequestVia, type DeviceStatus, type DeviceTrust, type DisplayPlace, type ID, type Member, type Role, type StartPairing, type TrustedDevice, type TrustedDevicesView } from '@homewick/shared';
import type { Migration } from './types.js';
import { HttpError, badRequest, forbidden, httpError, newId, notFound, nowIso, parse, secureCookie } from './util.js';
import { cleanDisplayConfig, describeDevice } from './devices.js';
import { registerDeviceWait } from './device-wait.js';
import { handleSubject } from './notification-subjects.js';
import { verifyNothing, verifyPin } from './pins.js';

export const DEVICE_COOKIE = 'homewick_device';
export const REQUEST_COOKIE = 'homewick_device_request';
/** The cookies' names before 0.8.7: still read, and moved to the new names (no device has to be approved again). */
export const LEGACY_DEVICE_COOKIE = 'hearth_device';
export const LEGACY_REQUEST_COOKIE = 'hearth_device_request';
/** A pairing code shown on a new device works for this long. */
export const PAIR_CODE_MINUTES = 10;
/** A start.homewick.app pairing: how long the display has to arrive with its ticket. */
export const START_MINUTES = 10;
/** The start site wall displays open instead of typing the household's address (Homewick Cloud only). */
export const START_ORIGIN = 'https://start.homewick.app';
/** A request made by signing in, an invite or a display link waits this long for a parent. */
export const REQUEST_MINUTES = 60;
/** After approval, the device has this long to collect its credential (it does so on its next check, within seconds). */
export const COLLECT_HOURS = 24;
/** The device cookie is renewed as it is used; this is how long it lasts unused. */
export const DEVICE_COOKIE_DAYS = 400;
/**
 * Browsers signed in before trusted devices existed have this long, from the update, to be confirmed (an admin's
 * own, with their PIN) or approved (everyone else's, by an admin). After that they ask like any new device.
 */
export const MIGRATION_DAYS = 30;
const DAY = 86_400_000;

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/** A newly paired display's settings: it may read what suits the place it is in. Not said (an older app): the usual place. */
const newConfig = (place: string | null | undefined): string => JSON.stringify(cleanDisplayConfig({ place: place ?? DEFAULT_DISPLAY_PLACE }));

/** Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Eight characters, shown as ABCD-EFGH: about 8.5 × 10^11 possibilities, live for ten minutes. */
export function newPairCode(): string {
  let out = '';
  const bytes = crypto.randomBytes(16);
  for (let i = 0; out.length < 8; i++) {
    const b = bytes[i % bytes.length]!;
    // Rejection sampling keeps every character equally likely.
    if (b < 248) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (i > 64) break;
  }
  return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}
export const normaliseCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const trustMigrations: Migration[] = [
  {
    // New table and columns only; nothing is deleted. Each live session signed in before this update becomes a
    // device "signed in before trusted devices", for a transition of MIGRATION_DAYS (see `migratedState`):
    //   - an admin's own phone or computer stays trusted for them, once they confirm their PIN on it;
    //   - every other browser (other grown-ups, children, wall displays) waits for an admin's approval
    //     in Settings → Trusted devices, and is not used until then;
    //   - either way, what is not confirmed or approved within the transition stops being trusted.
    // An older Homewick ignores the table and the columns, so going back a version needs no undo.
    id: 'core-auth-003-trusted-devices',
    sql: `
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        token_hash TEXT UNIQUE,
        request_hash TEXT UNIQUE,
        pair_code_hash TEXT UNIQUE,
        requested_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        requested_via TEXT NOT NULL,
        network TEXT NOT NULL DEFAULT '',
        requested_at TEXT NOT NULL,
        expires_at TEXT,
        decided_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        decided_at TEXT,
        approved_at TEXT,
        last_active_at TEXT,
        display_link_id TEXT REFERENCES display_links(id) ON DELETE SET NULL
      );
      CREATE INDEX devices_status ON devices(status);
      ALTER TABLE sessions ADD COLUMN device_id TEXT REFERENCES devices(id) ON DELETE CASCADE;
      CREATE INDEX sessions_device ON sessions(device_id);
      ALTER TABLE members ADD COLUMN pin_status TEXT NOT NULL DEFAULT 'legacy';
      INSERT INTO devices (id, kind, name, user_agent, status, requested_by, requested_via, requested_at, expires_at, approved_at, last_active_at, display_link_id)
        SELECT 'mig-' || s.id,
               CASE WHEN s.display_link_id IS NOT NULL THEN 'display' ELSE 'member' END,
               COALESCE((SELECT d.name FROM display_links d WHERE d.id = s.display_link_id), ''),
               s.user_agent,
               CASE WHEN m.role = 'admin' AND s.display_link_id IS NULL THEN 'approved' ELSE 'pending' END,
               s.member_id, 'migrated', s.created_at,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${MIGRATION_DAYS} days'),
               CASE WHEN m.role = 'admin' AND s.display_link_id IS NULL THEN s.created_at ELSE NULL END,
               s.last_seen_at, s.display_link_id
        FROM sessions s LEFT JOIN members m ON m.id = s.member_id
        WHERE s.display_link_id IS NOT NULL OR (m.id IS NOT NULL AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      UPDATE sessions SET device_id = 'mig-' || id WHERE ('mig-' || id) IN (SELECT id FROM devices);
    `,
  },
  {
    // Where a wall display paired through start.homewick.app is, kept until it arrives and its settings are made.
    // Adds a column only: an older Homewick ignores it.
    id: 'core-auth-006-display-place',
    sql: `ALTER TABLE devices ADD COLUMN display_place TEXT;`,
  },
  {
    // A new table only: who has signed in on each device (sessions come and go). Starts with who is signed in now.
    id: 'core-auth-008-device-members',
    sql: `
      CREATE TABLE auth_device_members (
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        PRIMARY KEY (device_id, member_id)
      );
      CREATE INDEX auth_device_members_member ON auth_device_members(member_id);
      INSERT OR IGNORE INTO auth_device_members (device_id, member_id)
        SELECT s.device_id, s.member_id FROM sessions s
        JOIN devices d ON d.id = s.device_id
        JOIN members m ON m.id = s.member_id;
    `,
  },
];

export interface DeviceRow {
  id: string;
  kind: 'member' | 'display';
  name: string;
  user_agent: string;
  status: DeviceStatus;
  token_hash: string | null;
  request_hash: string | null;
  pair_code_hash: string | null;
  requested_by: string | null;
  requested_via: DeviceRequestVia;
  network: string;
  requested_at: string;
  expires_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  approved_at: string | null;
  last_active_at: string | null;
  display_link_id: string | null;
  /** Where a display from start.homewick.app was said to be, until its settings are made. */
  display_place: string | null;
  /** A wall display whose admin has since been removed from the family: their name. */
  set_up_by_name?: string | null;
  /** A request made by joining with a "someone new" invite: the person that join made (removed if it is turned down). */
  joined_member_id?: string | null;
}

/**
 * A device signed in before trusted devices existed that an admin has not yet confirmed with their PIN on it.
 * Until then it is trusted for that admin only, and only to confirm their PIN (core/auth.ts).
 */
export const unverifiedMigrated = (r: Pick<DeviceRow, 'requested_via' | 'status' | 'decided_at'> | null | undefined): boolean =>
  Boolean(r && r.requested_via === 'migrated' && r.status === 'approved' && !r.decided_at);

/**
 * Trusted phones and computers from which a family admin can approve others: an admin with a PIN asked for it, has
 * signed in on it or is signed in on it now.
 */
export function approvingDevices(db: FastifyInstance['db']): string[] {
  return (
    db
      .prepare(
        `SELECT d.id FROM devices d
         WHERE d.status = 'approved' AND d.kind = 'member' AND d.token_hash IS NOT NULL AND EXISTS (
           SELECT 1 FROM members m WHERE m.role = 'admin' AND m.pin_hash IS NOT NULL AND (
             m.id = d.requested_by
             OR EXISTS (SELECT 1 FROM auth_device_members u WHERE u.device_id = d.id AND u.member_id = m.id)
             OR EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = d.id AND s.member_id = m.id)))`,
      )
      .all() as { id: string }[]
  ).map((r) => r.id);
}

/** Only the kind of network, never the address: private ranges are "home", loopback (a proxy on the same machine) is unknown. */
export function networkOf(ip: string): 'home' | 'internet' | '' {
  const a = ip.replace(/^::ffff:/, '');
  if (!a || a === '::1' || a.startsWith('127.')) return '';
  if (/^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a) || /^169\.254\./.test(a)) return 'home';
  if (/^f[cd][0-9a-f]{2}:/i.test(a) || /^fe80:/i.test(a)) return 'home';
  return 'internet';
}

/** A device's type for the list: phone, tablet, computer, app or display. */
export function deviceType(row: Pick<DeviceRow, 'kind' | 'user_agent'>): TrustedDevice['type'] {
  if (row.kind === 'display') return 'display';
  const d = describeDevice(row.user_agent);
  if (d.kind === 'app') return 'app';
  if (/iPad|Tablet/.test(row.user_agent) || (/Android/.test(row.user_agent) && !/Mobile/.test(row.user_agent))) return 'tablet';
  return d.kind === 'phone' ? 'phone' : 'computer';
}

export interface DeviceStore {
  byId(id: string): DeviceRow | undefined;
  /** The approved device this request's cookie belongs to, or null. */
  fromRequest(req: FastifyRequest): DeviceRow | null;
  /** A trusted device still holding the cookie under its name from before 0.8.7: give it the new name too. */
  carryOver(req: FastifyRequest, reply: FastifyReply): void;
  /** Send a trusted device its cookie again, with a full life from now. */
  renew(req: FastifyRequest, reply: FastifyReply): void;
  /** Issue this device its credential (a new cookie); the old credential, if any, stops working. */
  issue(req: FastifyRequest, reply: FastifyReply, id: string): void;
  touch(id: string): void;
  /** Revoke: the device and every session on it stop working at once. */
  revoke(id: string, by: ID | null): void;
  /** Remember that this person has signed in on this device. */
  noteSignIn(deviceId: string, memberId: ID): void;
  /**
   * Phones and computers, trusted or asking to be, that this person asked for or signed in on. `shared`: a grown-up,
   * or a child with a PIN, has asked for it or signed in on it too. A child without a PIN does not count.
   */
  usedBy(memberId: ID): (DeviceRow & { shared: number })[];
  /**
   * Trusted phones that this person added with a code, has not been seen signing in on, and nobody but children
   * without a PIN uses: theirs, or a child's tablet.
   */
  addedByCode(memberId: ID): DeviceRow[];
  setCookie(req: FastifyRequest, reply: FastifyReply, name: string, token: string, days: number): void;
}

/** Who has to do with each device: signed in on it before or now, or asked for it. */
const DEVICE_USERS = `used AS (
  SELECT device_id, member_id FROM auth_device_members
  UNION SELECT device_id, member_id FROM sessions WHERE device_id IS NOT NULL AND member_id IS NOT NULL
  UNION SELECT id, requested_by FROM devices WHERE requested_by IS NOT NULL
)`;
/**
 * The one rule for "someone else uses this device too", in removing a person and in forgetting a device: a grown-up,
 * or a child with a PIN. A child without a PIN does not count. Needs DEVICE_USERS, devices as `d` and @member.
 */
const SOMEONE_ELSE = `EXISTS (
  SELECT 1 FROM used u JOIN members m ON m.id = u.member_id
  WHERE u.device_id = d.id AND m.id != @member AND (m.role != 'child' OR m.pin_hash IS NOT NULL)
)`;

export function createDeviceStore(app: FastifyInstance): DeviceStore {
  const db = app.db;
  const q = {
    byId: db.prepare('SELECT * FROM devices WHERE id = ?'),
    byToken: db.prepare(`SELECT * FROM devices WHERE token_hash = ?`),
    setToken: db.prepare('UPDATE devices SET token_hash = ?, last_active_at = ? WHERE id = ?'),
    touch: db.prepare('UPDATE devices SET last_active_at = ? WHERE id = ?'),
    noteSignIn: db.prepare('INSERT OR IGNORE INTO auth_device_members (device_id, member_id) VALUES (?, ?)'),
    usedBy: db.prepare(
      `WITH ${DEVICE_USERS}
       SELECT d.*, ${SOMEONE_ELSE} AS shared FROM devices d
       WHERE d.kind = 'member' AND d.status IN ('approved', 'pending') AND d.id IN (SELECT device_id FROM used WHERE member_id = @member)
       ORDER BY d.requested_at`,
    ),
    addedByCode: db.prepare(
      `WITH ${DEVICE_USERS}
       SELECT d.* FROM devices d
       WHERE d.kind = 'member' AND d.status = 'approved' AND d.requested_via = 'code' AND d.decided_by = @member
         AND d.id NOT IN (SELECT device_id FROM used WHERE member_id = @member) AND NOT ${SOMEONE_ELSE}
       ORDER BY d.requested_at`,
    ),
  };
  const setCookie: DeviceStore['setCookie'] = (req, reply, name, token, days) =>
    reply.setCookie(name, token, {
      path: '/',
      httpOnly: true,
      // Strict: the cookie only travels with requests the household's own pages make.
      sameSite: 'strict',
      secure: secureCookie(req),
      expires: new Date(Date.now() + days * DAY),
    });
  return {
    byId: (id) => q.byId.get(id) as DeviceRow | undefined,
    fromRequest(req) {
      const token = req.cookies[DEVICE_COOKIE] ?? req.cookies[LEGACY_DEVICE_COOKIE];
      if (!token || token.length > 100) return null;
      const row = q.byToken.get(sha256(token)) as DeviceRow | undefined;
      if (!row || row.status !== 'approved') return null;
      // A browser from before trusted devices that its admin never confirmed is trusted only for its transition
      // time, whether or not the tidy-up has run since.
      if (row.requested_via === 'migrated' && !row.decided_at && row.expires_at && row.expires_at < nowIso()) return null;
      return row;
    },
    carryOver(req, reply) {
      // The old cookie stays until it expires, so going back to an earlier release keeps the device trusted.
      const old = req.cookies[LEGACY_DEVICE_COOKIE];
      if (old && !req.cookies[DEVICE_COOKIE]) setCookie(req, reply, DEVICE_COOKIE, old, DEVICE_COOKIE_DAYS);
    },
    renew(req, reply) {
      const held = req.cookies[DEVICE_COOKIE];
      if (held && held.length <= 100) setCookie(req, reply, DEVICE_COOKIE, held, DEVICE_COOKIE_DAYS);
    },
    issue(req, reply, id) {
      const token = randomToken();
      q.setToken.run(sha256(token), nowIso(), id);
      setCookie(req, reply, DEVICE_COOKIE, token, DEVICE_COOKIE_DAYS);
    },
    touch: (id) => void q.touch.run(nowIso(), id),
    noteSignIn: (deviceId, memberId) => void q.noteSignIn.run(deviceId, memberId),
    usedBy: (memberId) => q.usedBy.all({ member: memberId }) as (DeviceRow & { shared: number })[],
    addedByCode: (memberId) => q.addedByCode.all({ member: memberId }) as DeviceRow[],
    revoke(id, by) {
      db.transaction(() => {
        db.prepare(`UPDATE devices SET status = 'revoked', decided_by = ?, decided_at = ?, token_hash = NULL, request_hash = NULL, pair_code_hash = NULL WHERE id = ?`).run(by, nowIso(), id);
        db.prepare('DELETE FROM sessions WHERE device_id = ?').run(id);
      })();
    },
    setCookie,
  };
}

/** What `registerTrust` needs from core auth. */
export interface TrustDeps {
  store: DeviceStore;
  memberRows(): { id: string; name: string; role: Role; pin_hash: string | null }[];
  /** The signed-in admin, after checking the PIN they just typed. Throws otherwise. */
  confirmParent(req: FastifyRequest, pin: unknown): { id: ID; name: string };
  activity(req: FastifyRequest | null, entry: { action: string; recordType: string; recordId: ID | null; summary: string; memberId?: ID | null }): void;
  /** Start a wall display's session on a just-approved display device. */
  startDisplaySession(req: FastifyRequest, reply: FastifyReply, device: DeviceRow): void;
  /** End live streams of these sessions (they were revoked). */
  dropSessions(ids: string[]): void;
  /** A just-approved phone asked for by someone (with their invite link, or their name and PIN): sign them in on it. */
  startMemberSession(req: FastifyRequest, reply: FastifyReply, device: DeviceRow): void;
  /** Remove someone who joined with a "someone new" invite whose device was then turned down. */
  removeJoinedMember(req: FastifyRequest, memberId: ID, by: { id: ID; name: string }): void;
}

export interface Trust {
  /** This browser's standing, for `GET /api/auth/status`; collects a credential the moment it is approved. */
  standing(req: FastifyRequest, reply: FastifyReply): DeviceTrust;
  /** Make a pending request for this browser (invites, display links). Returns its standing. */
  request(req: FastifyRequest, reply: FastifyReply, opts: { via: DeviceRequestVia; kind: 'member' | 'display'; requestedBy: ID | null; displayLinkId?: ID | null; minutes?: number; joinedMember?: boolean }): DeviceTrust;
  /**
   * A browser signed in before trusted devices whose device waits for an admin (core-auth-003): give it the
   * request cookie, once, so it can collect its credential when an admin approves it. Tells the admins.
   */
  adoptMigrated(req: FastifyRequest, reply: FastifyReply, device: DeviceRow): void;
  /** An admin has just proved their PIN on their own device from before trusted devices: it is now fully trusted. */
  verifyMigrated(device: DeviceRow, memberId: ID): void;
  /** Mark requests, and devices from before trusted devices, whose time is up as expired. */
  expireOld(): void;
  /**
   * End this person's sign-in and invite requests that have not been collected yet, approved or not: they were made
   * with a PIN that has since changed.
   */
  cancelRequestsOf(memberId: ID): void;
  /** Throws 429 if `request` would be refused for this device right now. Changes nothing. */
  ensureCanRequest(req: FastifyRequest): void;
  /** Approve a device for setup or recovery (the household's own server vouched for it) and issue its credential. */
  approveHere(req: FastifyRequest, reply: FastifyReply, opts: { via: 'setup' | 'recovery' | 'demo'; requestedBy: ID | null; kind?: 'member' | 'display' }): DeviceRow;
}

/**
 * The key an address is counted under. One home or phone connection has a single IPv4 address but a whole block
 * of IPv6 ones (a /64), so IPv6 addresses are counted by their block: changing the last half of the address does
 * not give anyone a fresh allowance.
 */
export function clientKey(ip: string): string {
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  const [head = '', tail = ''] = ip.toLowerCase().split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${full.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * The hard ceiling on a map of limits: the oldest entries go first. The counts for the whole household and for each
 * person are kept when others are dropped.
 */
export function trimLimits<V>(map: Map<string, V>, max: number): void {
  if (map.size <= max) return;
  for (const k of map.keys()) {
    if (k === 'all' || k.endsWith(':all') || k.includes('member:')) continue;
    map.delete(k);
    if (map.size <= max) break;
  }
}

export function registerTrust(app: FastifyInstance, deps: TrustDeps): Trust {
  const db = app.db;
  const { store } = deps;
  /** The live connections of devices waiting for an answer (GET /api/stream/device). */
  const deviceWait = registerDeviceWait(app, (cookies) => {
    const token = cookies[REQUEST_COOKIE] ?? cookies[LEGACY_REQUEST_COOKIE];
    return token && token.length <= 100 ? sha256(token) : null;
  });

  const memberName = (id: string | null) => (id ? (deps.memberRows().find((m) => m.id === id)?.name ?? null) : null);
  const memberRole = (id: string | null) => (id ? (deps.memberRows().find((m) => m.id === id)?.role ?? null) : null);
  /** The name a device gets when a parent approves it without naming it: "Leo's phone", so devices can be told apart. */
  const defaultName = (r: DeviceRow): string | undefined => {
    const who = memberName(r.requested_by);
    if (!who || r.kind === 'display' || r.name) return undefined;
    const type = deviceType(r);
    return `${who}’s ${type === 'app' ? 'phone' : type}`.slice(0, 40);
  };
  const ref = (id: string | null): Pick<Member, 'id' | 'name'> | null => {
    const name = memberName(id);
    return id && name ? { id, name } : null;
  };

  /** Requests past their time are marked expired, so they never come back. */
  const expireOld = () => {
    const now = nowIso();
    // The request token is kept, so the asking device is told once that its request ran out (see `standing`).
    db.prepare(`UPDATE devices SET status = 'expired', pair_code_hash = NULL WHERE status = 'pending' AND expires_at < ?`).run(now);
    // Approved but never collected (the device went away): the credential can no longer be collected.
    db.prepare(`UPDATE devices SET status = 'expired', request_hash = NULL WHERE status = 'approved' AND token_hash IS NULL AND requested_via NOT IN ('migrated') AND approved_at < ?`).run(new Date(Date.now() - COLLECT_HOURS * 3_600_000).toISOString());
    // A display paired with a start.homewick.app code that never arrived: its ticket lasts only its ten minutes.
    db.prepare(`UPDATE devices SET status = 'expired', request_hash = NULL WHERE status = 'approved' AND token_hash IS NULL AND requested_via = 'start' AND expires_at < ?`).run(now);
    // Signed in before trusted devices: what was not confirmed or collected within the transition stops being trusted.
    const ended = db.prepare(`SELECT id FROM devices WHERE status = 'approved' AND requested_via = 'migrated' AND expires_at < ? AND (decided_at IS NULL OR token_hash IS NULL)`).all(now) as { id: string }[];
    for (const { id } of ended) {
      const sessions = (db.prepare('SELECT id FROM sessions WHERE device_id = ?').all(id) as { id: string }[]).map((r) => r.id);
      db.prepare(`UPDATE devices SET status = 'expired', token_hash = NULL, request_hash = NULL WHERE id = ?`).run(id);
      db.prepare('DELETE FROM sessions WHERE device_id = ?').run(id);
      deps.dropSessions(sessions);
    }
  };

  const label = (r: DeviceRow) => r.name || (r.kind === 'display' ? 'Wall display' : describeDevice(r.user_agent).device);

  /** The device took its own request back, or asks in another way now. */
  const withdraw = (token: string): void => {
    const r = db.prepare(`SELECT id, requested_via FROM devices WHERE request_hash = ? AND status = 'pending'`).get(sha256(token)) as Pick<DeviceRow, 'id' | 'requested_via'> | undefined;
    if (!r) return;
    db.prepare(`UPDATE devices SET status = 'expired', request_hash = NULL, pair_code_hash = NULL WHERE id = ?`).run(r.id);
    deviceWait.look();
    // Off the admins' list at once (a code was never on it).
    if (r.requested_via !== 'code') app.bus.publish('members');
  };

  /**
   * They joined with a "someone new" link, and since then nobody has approved a device for them and they have not
   * signed in anywhere: turning their next request down still undoes the join.
   */
  const joinStillWaiting = (memberId: ID): boolean =>
    db
      .prepare(
        `SELECT 1 FROM devices j WHERE j.joined_member_id = ?
         AND NOT EXISTS (SELECT 1 FROM devices a WHERE a.requested_by = j.joined_member_id AND a.approved_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM auth_device_members u WHERE u.member_id = j.joined_member_id)
         LIMIT 1`,
      )
      .get(memberId) !== undefined;

  const insertPending = (req: FastifyRequest, reply: FastifyReply, opts: { via: DeviceRequestVia; kind: 'member' | 'display'; requestedBy: ID | null; displayLinkId?: ID | null; minutes: number; pairCode?: string; joinedMember?: boolean }): DeviceRow => {
    // A browser has one request at a time: a new one replaces the last.
    const old = req.cookies[REQUEST_COOKIE] ?? req.cookies[LEGACY_REQUEST_COOKIE];
    if (old && old.length <= 100) withdraw(old);
    const token = randomToken();
    const now = Date.now();
    const row: DeviceRow = {
      id: newId(),
      kind: opts.kind,
      name: '',
      user_agent: String(req.headers['user-agent'] ?? '').slice(0, 300),
      status: 'pending',
      token_hash: null,
      request_hash: sha256(token),
      pair_code_hash: opts.pairCode ? sha256(normaliseCode(opts.pairCode)) : null,
      requested_by: opts.requestedBy,
      requested_via: opts.via,
      network: networkOf(String(req.ip ?? '')),
      requested_at: new Date(now).toISOString(),
      expires_at: new Date(now + opts.minutes * 60_000).toISOString(),
      decided_by: null,
      decided_at: null,
      approved_at: null,
      last_active_at: null,
      display_link_id: opts.displayLinkId ?? null,
      display_place: null,
      joined_member_id: opts.joinedMember || (opts.via === 'sign-in' && opts.requestedBy && joinStillWaiting(opts.requestedBy)) ? opts.requestedBy : null,
    };
    db.prepare(
      `INSERT INTO devices (id, kind, name, user_agent, status, token_hash, request_hash, pair_code_hash, requested_by, requested_via, network, requested_at, expires_at, display_link_id, joined_member_id)
       VALUES (@id, @kind, @name, @user_agent, @status, @token_hash, @request_hash, @pair_code_hash, @requested_by, @requested_via, @network, @requested_at, @expires_at, @display_link_id, @joined_member_id)`,
    ).run(row);
    store.setCookie(req, reply, REQUEST_COOKIE, token, 2);
    return row;
  };

  const trustOf = (r: DeviceRow): DeviceTrust => ({ status: r.status, kind: r.kind, via: r.requested_via, expiresAt: r.status === 'pending' ? r.expires_at : null });

  /** Tell the admins a device is asking (not for pairing codes: a parent is already holding that device). */
  const notifyAdmins = (r: DeviceRow) => {
    const admins = deps.memberRows().filter((m) => m.role === 'admin').map((m) => m.id);
    const who = memberName(r.requested_by);
    const what = r.kind === 'display' ? 'A wall display' : `${describeDevice(r.user_agent).device}`;
    void app.services.notify
      ?.send({
        kind: 'security',
        title: 'A new device is asking to join',
        body: `${what}${who ? ` for ${who}` : ''}. Approve it only if you recognise it.`,
        url: '/settings/devices',
        memberIds: admins,
        dedupeKey: `device-request-${r.id}`,
        // It ends for every admin once the request is answered, withdrawn or out of time (see the handler below).
        about: { type: 'device-request', id: r.id },
        ...(r.expires_at ? { expiresAt: r.expires_at } : {}),
      })
      .catch((err: unknown) => app.log.warn({ err }, 'could not send the device request notification'));
    app.bus.publish('members');
  };

  /**
   * "A new device is asking to join" stays on admins' phones only while the request is waiting. There is deliberately
   * no button: approving a device needs the admin's PIN, so a tap on a notification only opens Settings > Devices.
   */
  handleSubject(app, 'device-request', {
    topics: ['members'],
    state(about, memberId) {
      // Only admins are asked, so someone who is no longer one has nothing to answer.
      if (deps.memberRows().find((m) => m.id === memberId)?.role !== 'admin') return { open: false, how: 'gone' };
      const r = store.byId(about.id);
      if (!r) return { open: false, how: 'gone' };
      // Expiry is only written down when something next looks at the list, so the clock is read here too.
      if (r.status === 'pending') return r.expires_at && r.expires_at < nowIso() ? { open: false, how: 'expired' } : { open: true };
      if (r.status === 'approved' || r.status === 'rejected') return { open: false, how: 'done', by: r.decided_by };
      // Withdrawn by the asking device, replaced by a newer request, or timed out.
      return { open: false, how: r.status === 'expired' ? 'expired' : 'gone' };
    },
  });

  /* ───────────── Limits on asking (no PINs involved: just stop floods) ───────────── */
  const asks = new Map<string, number[]>();
  /** Would one more ask go over the limit? Counts nothing. */
  const atLimit = (key: string, limit: number, windowMs: number) => {
    const now = Date.now();
    return (asks.get(key) ?? []).filter((t) => now - t < windowMs).length >= limit;
  };
  const tooMany = (key: string, limit: number, windowMs: number) => {
    const now = Date.now();
    const list = (asks.get(key) ?? []).filter((t) => now - t < windowMs);
    if (list.length >= limit) {
      asks.set(key, list);
      return true;
    }
    list.push(now);
    asks.set(key, list);
    if (asks.size > MAX_TRACKED * 1.5) trimLimits(asks, MAX_TRACKED);
    return false;
  };
  /**
   * The answer when one network has asked for too many new devices to be approved in the hour. Same limit as before;
   * only the answer is more specific: its own status, and how long until the oldest ask in the window ages out.
   */
  const networkLimit = (key: string, limit: number, windowMs: number) => {
    const now = Date.now();
    const list = (asks.get(key) ?? []).filter((t) => now - t < windowMs).sort((a, b) => a - b);
    const first = list[Math.max(0, list.length - limit)];
    const seconds = first === undefined ? 0 : Math.max(1, Math.min(Math.ceil(windowMs / 1000), Math.ceil((first + windowMs - now) / 1000)));
    return new HttpError(429, 'too_many_devices', 'Too many new devices have asked for approval from this network in the last hour. Wait a little, then try again.', seconds > 0 ? { retryAfterSeconds: seconds } : undefined);
  };
  /** Pending requests a household can hold at once (expired ones, and browsers from before trusted devices, do not count). */
  const MAX_PENDING = 30;
  // Pairing codes are not counted here: anyone can ask for one, nobody is told, and each lasts ten minutes. They
  // have a ceiling of their own, so a flood of them can never use up the room for requests a parent has to answer.
  const pendingCount = () => (db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE status = 'pending' AND requested_via NOT IN ('migrated', 'code')`).get() as { n: number }).n;
  const MAX_PENDING_CODES = 200;
  /** Places over that ceiling kept for devices on the home network. */
  const HOME_CODES = 20;
  const pendingCodes = () => (db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE status = 'pending' AND requested_via = 'code'`).get() as { n: number }).n;

  /* ───────────── Asking with a name and PIN (from a device nobody has approved) ───────────── */
  // These limits are separate from sign-in on trusted devices, so someone who only knows the address
  // cannot lock a parent out of their own phone by guessing.
  type Bucket = { fails: number[]; lockUntil: number; level: number; lastAt: number };
  const untrusted = new Map<string, Bucket>();
  const lockedFor = (key: string) => Math.max(0, (untrusted.get(key)?.lockUntil ?? 0) - Date.now());
  /** `escalate: false` keeps every pause the same length (a brake on a flood, not a punishment that grows). */
  const failUntrusted = (key: string, limit: number, baseMs: number, escalate = true) => {
    const now = Date.now();
    let b = untrusted.get(key) ?? { fails: [], lockUntil: 0, level: 0, lastAt: now };
    // A quiet day forgets how far the pauses had grown.
    if (now - b.lastAt > DAY && b.lockUntil < now) b = { fails: [], lockUntil: 0, level: 0, lastAt: now };
    b.fails = b.fails.filter((t) => now - t < 3_600_000);
    b.fails.push(now);
    b.lastAt = now;
    if (b.fails.length >= limit) {
      b.lockUntil = now + Math.min(baseMs * 2 ** b.level, DAY);
      if (escalate) b.level += 1;
      b.fails = [];
    }
    untrusted.set(key, b);
    if (untrusted.size > MAX_TRACKED * 1.5) trimLimits(untrusted, MAX_TRACKED);
  };

  // Tidied on a timer, not on each request: entries whose windows have passed go, and a hard ceiling limits the
  // memory used (`trimLimits`).
  const MAX_TRACKED = 20_000;
  const sweep = () => {
    const now = Date.now();
    for (const [k, v] of asks) if (!v.some((t) => now - t < 3_600_000)) asks.delete(k);
    for (const [k, v] of untrusted) if (v.lockUntil < now && now - v.lastAt > DAY) untrusted.delete(k);
    for (const [k, v] of codeMisses) if (v.until < now) codeMisses.delete(k);
    trimLimits(asks, MAX_TRACKED);
    trimLimits(untrusted, MAX_TRACKED);
    trimLimits(codeMisses, MAX_TRACKED);
  };
  const sweeper = setInterval(sweep, 5 * 60_000);
  sweeper.unref();
  app.addHook('onClose', async () => clearInterval(sweeper));

  /* ───────────── Routes for the device that is asking ───────────── */

  const requestBody = z.discriminatedUnion('via', [
    z.object({ via: z.literal('code'), kind: z.enum(['member', 'display']).optional() }),
    z.object({ via: z.literal('sign-in'), name: z.string().trim().min(1).max(40), pin: z.string().max(12) }),
  ]);

  app.post('/api/auth/device/request', { config: { public: true } }, async (req, reply): Promise<DeviceRequestResult> => {
    if ((db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n === 0) throw httpError(409, 'not_setup', 'This household is not set up yet');
    if (store.fromRequest(req)) throw httpError(409, 'already_trusted', 'This device is already trusted');
    const body = parse(requestBody, req.body);
    const ip = clientKey(String(req.ip ?? ''));
    expireOld();
    const pending = pendingCount();

    if (body.via === 'code') {
      const networkFull = tooMany(`code:${ip}`, 10, 3_600_000);
      if (networkFull) throw networkLimit(`code:${ip}`, 10, 3_600_000);
      const atHome = networkOf(String(req.ip ?? '')) === 'home';
      if (tooMany(atHome ? 'code:home:all' : 'code:all', 600, 3_600_000) || pendingCodes() >= MAX_PENDING_CODES + (atHome ? HOME_CODES : 0)) {
        throw httpError(429, 'too_many_requests', 'Too many requests from here. Try again later.');
      }
      const pairCode = newPairCode();
      const row = insertPending(req, reply, { via: 'code', kind: body.kind ?? 'member', requestedBy: null, minutes: PAIR_CODE_MINUTES, pairCode });
      return { device: trustOf(row), pairCode };
    }

    // Name and PIN: the same answer for an unknown name and a wrong PIN, after the same work.
    const ipKey = `ip:${ip}`;
    const wait = Math.max(lockedFor(ipKey), lockedFor('all'));
    if (wait > 0) throw httpError(429, 'locked', `Too many tries. Try again in ${Math.ceil(wait / 60_000)} minutes.`);
    if (pending >= MAX_PENDING) throw httpError(429, 'too_many_requests', 'Too many requests are waiting. Try again later.');
    const wanted = body.name.toLowerCase();
    const matches = deps.memberRows().filter((m) => m.name.trim().toLowerCase() === wanted && m.pin_hash);
    // Checked here, not with the sign-in limits: a wrong guess from a device nobody has approved never
    // locks the person out of the devices they already use.
    let who: (typeof matches)[number] | null = null;
    let checked = false;
    for (const m of matches) {
      if (lockedFor(`member:${m.id}`) > 0) continue;
      checked = true;
      if (verifyPin(body.pin, m.pin_hash!)) {
        who = m;
        break;
      }
    }
    // The same work whether the name is unknown, known, or known and paused.
    if (!checked) verifyNothing(body.pin);
    if (!who) {
      failUntrusted(ipKey, 5, 15 * 60_000);
      // Across every address: a brake on a flood of guesses, short and never growing, so that people who only
      // know the household's address cannot keep the name-and-PIN way in shut for everyone.
      failUntrusted('all', 120, 5 * 60_000, false);
      // Not while that person is paused: their PIN was not looked at, so the pause does not get longer.
      for (const m of matches) if (lockedFor(`member:${m.id}`) === 0) failUntrusted(`member:${m.id}`, 5, 15 * 60_000);
      deps.activity(req, { action: 'device-request-refused', recordType: 'device', recordId: null, summary: `A device that is not trusted tried to sign in and was refused (${describeDevice(String(req.headers['user-agent'] ?? '')).device})`, memberId: null });
      throw httpError(401, 'not_recognised', 'That name and PIN were not recognised.');
    }
    // Each request tells every admin, so a right PIN has a limit too: per network and per person.
    const netKey = `pin-req:${ip}`;
    const memberKey = `pin-req:member:${who.id}`;
    if (atLimit(netKey, 10, 3_600_000)) throw networkLimit(netKey, 10, 3_600_000);
    if (tooMany(memberKey, 10, 3_600_000)) throw httpError(429, 'too_many_requests', `Too many new devices have asked for approval for ${who.name} in the last hour. Wait a little, then try again.`);
    tooMany(netKey, 10, 3_600_000);
    const row = insertPending(req, reply, { via: 'sign-in', kind: 'member', requestedBy: who.id, minutes: REQUEST_MINUTES });
    deps.activity(req, { action: 'device-requested', recordType: 'device', recordId: row.id, summary: `${who.name} asked for ${describeDevice(row.user_agent).device} to be trusted`, memberId: who.id });
    notifyAdmins(row);
    return { device: trustOf(row) };
  });

  /**
   * A wall display sent here by start.homewick.app collects the credential a parent approved for it (`startPairing`),
   * with the ticket from its URL fragment. Once only, within START_MINUTES; a display already trusted here is given
   * the new credential (it is being set up again).
   */
  app.post('/api/auth/device/start-ticket', { config: { public: true } }, async (req, reply): Promise<DeviceTrust> => {
    const ip = clientKey(String(req.ip ?? ''));
    const body = z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), replaceSession: z.boolean().optional() });
    const waiting = (ticket: string) =>
      db.prepare(`SELECT * FROM devices WHERE request_hash = ? AND requested_via = 'start' AND status = 'approved' AND token_hash IS NULL AND expires_at >= ?`).get(sha256(ticket), nowIso()) as DeviceRow | undefined;
    // A ticket that is waiting is always taken: only other asks are counted, for each network by itself.
    const sent = body.safeParse(req.body);
    if (!(sent.success && waiting(sent.data.ticket)) && tooMany(`ticket:${ip}`, 20, 3_600_000)) throw httpError(429, 'too_many_requests', 'Too many requests from here. Try again later.');
    const { ticket, replaceSession } = parse(body, req.body);
    // As with an invite link: a phone or computer somebody uses is only turned into a display when they agree.
    if ((req.auth?.memberId || req.homewickDevice?.kind === 'member') && replaceSession !== true) {
      throw httpError(409, 'session_in_use', 'This device is already in use. Open the set-up link again and choose Continue.');
    }
    expireOld();
    const hash = sha256(ticket);
    const r = waiting(ticket);
    if (!r) throw httpError(404, 'bad_ticket', 'This set-up link has expired or was already used. Get a new code on the display.');
    // Spent in the same statement that checks it, so two tabs racing with one ticket cannot both collect.
    const spent = db.prepare('UPDATE devices SET request_hash = NULL, user_agent = ?, network = ? WHERE id = ? AND request_hash = ? AND token_hash IS NULL').run(String(req.headers['user-agent'] ?? '').slice(0, 300), networkOf(String(req.ip ?? '')), r.id, hash);
    if (spent.changes !== 1) throw httpError(404, 'bad_ticket', 'This set-up link has expired or was already used. Get a new code on the display.');
    if (!r.display_link_id) {
      const linkId = newId();
      db.prepare('INSERT INTO display_links (id, name, key_hash, created_at, config) VALUES (?, ?, ?, ?, ?)').run(linkId, r.name || 'Wall display', sha256(randomToken()), nowIso(), newConfig(r.display_place));
      db.prepare('UPDATE devices SET display_link_id = ? WHERE id = ?').run(linkId, r.id);
    }
    store.issue(req, reply, r.id);
    const row = store.byId(r.id)!;
    req.homewickDevice = row;
    deps.startDisplaySession(req, reply, row);
    deps.activity(req, { action: 'device-joined', recordType: 'device', recordId: row.id, summary: `${label(row)} arrived from start.homewick.app and is now a trusted device`, memberId: null });
    app.bus.publish('members');
    return { status: 'approved', kind: 'display', via: 'start', expiresAt: null };
  });

  app.delete('/api/auth/device/request', { config: { public: true } }, async (req, reply) => {
    const token = req.cookies[REQUEST_COOKIE] ?? req.cookies[LEGACY_REQUEST_COOKIE];
    if (token && token.length <= 100) withdraw(token);
    reply.clearCookie(REQUEST_COOKIE, { path: '/' });
    reply.clearCookie(LEGACY_REQUEST_COOKIE, { path: '/' });
    return { ok: true };
  });

  /* ───────────── Parents: Settings → Trusted devices ───────────── */

  const signedInOn = (deviceId: string) =>
    (db.prepare(`SELECT DISTINCT m.id, m.name FROM sessions s JOIN members m ON m.id = s.member_id WHERE s.device_id = ?`).all(deviceId) as { id: string; name: string }[]);

  const toView = (r: DeviceRow, current: string | null): TrustedDevice => ({
    id: r.id,
    kind: r.kind,
    name: label(r),
    device: r.kind === 'display' && !r.user_agent ? 'Wall display' : describeDevice(r.user_agent).device,
    type: deviceType(r),
    status: r.status,
    via: r.requested_via,
    requestedBy: ref(r.requested_by),
    requestedAt: r.requested_at,
    // A request's deadline; for a device from before trusted devices, the date it stops being trusted unless confirmed.
    expiresAt: r.status === 'pending' || unverifiedMigrated(r) || (r.requested_via === 'migrated' && r.status === 'approved' && !r.token_hash) ? r.expires_at : null,
    network: r.network === 'home' || r.network === 'internet' ? r.network : null,
    approvedAt: r.approved_at,
    decidedBy: ref(r.decided_by),
    ...(!ref(r.decided_by) && r.set_up_by_name ? { setUpByName: r.set_up_by_name } : {}),
    decidedAt: r.decided_at,
    lastActiveAt: r.last_active_at,
    displayLinkId: r.display_link_id,
    signedIn: signedInOn(r.id),
    current: r.id === current,
    ...(r.status === 'pending' && r.joined_member_id ? { joining: { role: memberRole(r.joined_member_id) ?? 'child' } } : {}),
  });

  const memberOnly = (req: FastifyRequest) => {
    if (!req.auth?.memberId || req.auth.role === 'display') throw forbidden('Only a family admin can do that');
  };

  app.get('/api/security/devices', { config: { admin: true } }, async (req): Promise<TrustedDevicesView> => {
    memberOnly(req);
    expireOld();
    const current = req.homewickDevice?.id ?? null;
    const recent = new Date(Date.now() - 30 * DAY).toISOString();
    const rows = db.prepare(`SELECT * FROM devices WHERE status IN ('approved', 'pending') OR decided_at > ? ORDER BY COALESCE(last_active_at, requested_at) DESC`).all(recent) as DeviceRow[];
    return {
      // A pairing-code request is not listed: only the parent holding that device knows its code.
      requests: rows.filter((r) => r.status === 'pending' && r.requested_via !== 'code').map((r) => toView(r, current)),
      devices: rows.filter((r) => r.status !== 'pending' && !(r.status === 'approved' && !r.token_hash && r.requested_via !== 'migrated')).map((r) => toView(r, current)),
    };
  });

  const pendingRow = (id: string): DeviceRow => {
    expireOld();
    const r = store.byId(id);
    if (!r) throw notFound('No such device');
    if (r.status !== 'pending') throw httpError(409, 'not_pending', r.status === 'expired' ? 'That request has expired. Ask for a new one.' : 'That request has already been answered.');
    return r;
  };

  /** Approve exactly once: a request answered elsewhere a moment ago cannot be answered again. */
  const decide = (r: DeviceRow, status: 'approved' | 'rejected', by: ID, set: { name?: string; kind?: 'member' | 'display'; displayLinkId?: ID | null } = {}): void => {
    const now = nowIso();
    const res = db
      .prepare(
        `UPDATE devices SET status = ?, decided_by = ?, decided_at = ?, approved_at = ?, pair_code_hash = NULL,
           name = COALESCE(?, name), kind = COALESCE(?, kind), display_link_id = COALESCE(?, display_link_id)
         WHERE id = ? AND status = 'pending' AND expires_at >= ?`,
      )
      .run(status, by, now, status === 'approved' ? now : null, set.name ?? null, set.kind ?? null, set.displayLinkId ?? null, r.id, now);
    if (res.changes !== 1) throw httpError(409, 'not_pending', 'That request has already been answered or has expired.');
    deviceWait.look();
  };

  const nameSchema = z.string().trim().min(1).max(40);

  app.post<{ Params: { id: string } }>('/api/security/devices/:id/approve', { config: { admin: true } }, async (req) => {
    memberOnly(req);
    const body = parse(z.object({ parentPin: z.string().max(12), name: nameSchema.optional() }), req.body);
    const r = pendingRow(req.params.id);
    if (r.requested_via === 'code') throw httpError(409, 'use_code', 'Type in the code shown on that device instead.');
    const parent = deps.confirmParent(req, body.parentPin);
    const name = body.name ?? defaultName(r);
    decide(r, 'approved', parent.id, { name });
    deps.activity(req, { action: 'device-approved', recordType: 'device', recordId: r.id, summary: `${parent.name} approved ${name ?? label(r)}${memberName(r.requested_by) ? ` for ${memberName(r.requested_by)}` : ''}` });
    app.bus.publish('members');
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/security/devices/:id/reject', { config: { admin: true } }, async (req) => {
    memberOnly(req);
    const body = parse(z.object({ parentPin: z.string().max(12) }), req.body);
    const r = pendingRow(req.params.id);
    const parent = deps.confirmParent(req, body.parentPin);
    decide(r, 'rejected', parent.id);
    deps.activity(req, { action: 'device-rejected', recordType: 'device', recordId: r.id, summary: `${parent.name} turned down ${label(r)}${memberName(r.requested_by) ? ` (asked for by ${memberName(r.requested_by)})` : ''}` });
    // Someone who joined with a "someone new" invite on this device: turning it down undoes the join, so they
    // can no longer sign in anywhere (their sessions go with them).
    if (r.joined_member_id && memberName(r.joined_member_id) && memberRole(r.joined_member_id) !== 'admin') deps.removeJoinedMember(req, r.joined_member_id, parent);
    app.bus.publish('members');
    return { ok: true };
  });

  // Wrong codes, per parent session: five, then a pause.
  const codeMisses = new Map<string, { n: number; until: number }>();
  /**
   * start.homewick.app (Homewick Cloud): the code is the start site's, not ours. The parent has just proved their PIN,
   * so the display is approved now, waiting to be collected with a one-time ticket that only the parent's browser
   * receives. That browser hands {code, ticket} to the start site (this server never contacts it: cloud households
   * have no internet access); the display collects it at /display/join, within START_MINUTES. Only the ticket's hash
   * is kept. New display settings are made when the display arrives, so a code that goes nowhere leaves nothing behind.
   */
  const startPairing = (req: FastifyRequest, parent: { id: ID; name: string }, opts: { name: string; displayLinkId: ID | null; place: DisplayPlace | null }): StartPairing => {
    if (opts.displayLinkId && !db.prepare('SELECT 1 FROM display_links WHERE id = ?').get(opts.displayLinkId)) throw notFound('No such display settings');
    const ticket = randomToken();
    const now = Date.now();
    const id = newId();
    db.prepare(
      `INSERT INTO devices (id, kind, name, user_agent, status, request_hash, requested_via, network, requested_at, expires_at, decided_by, decided_at, approved_at, display_link_id, display_place)
       VALUES (?, 'display', ?, '', 'approved', ?, 'start', '', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, opts.name, sha256(ticket), new Date(now).toISOString(), new Date(now + START_MINUTES * 60_000).toISOString(), parent.id, new Date(now).toISOString(), new Date(now).toISOString(), opts.displayLinkId, opts.place);
    deps.activity(req, { action: 'device-approved', recordType: 'device', recordId: id, summary: `${parent.name} paired the wall display "${opts.name}" with a code from start.homewick.app` });
    return { start: { deviceId: id, ticket, householdName: app.settings.get().householdName, origin: START_ORIGIN } };
  };

  // A start.homewick.app code that the start site did not know (or was already used): the ticket is withdrawn.
  app.delete<{ Params: { id: string } }>('/api/security/devices/start/:id', { config: { admin: true } }, async (req) => {
    memberOnly(req);
    db.prepare(`UPDATE devices SET status = 'expired', request_hash = NULL WHERE id = ? AND requested_via = 'start' AND status = 'approved' AND token_hash IS NULL`).run(req.params.id);
    return { ok: true };
  });

  app.post('/api/security/devices/pair', { config: { admin: true } }, async (req): Promise<TrustedDevice | StartPairing> => {
    memberOnly(req);
    const body = parse(
      z.object({
        code: z.string().max(20),
        parentPin: z.string().max(12),
        kind: z.enum(['member', 'display']),
        name: nameSchema.optional(),
        displayLinkId: z.string().max(60).nullable().optional(),
        // Where a new display is. Not used with `displayLinkId`: an existing display keeps its set-up.
        place: z.enum(['hallway', 'kitchen', 'private']).optional(),
      }),
      req.body,
    );
    const key = req.auth!.sessionId;
    const miss = codeMisses.get(key);
    if (miss && miss.until > Date.now()) throw httpError(429, 'locked', 'Too many wrong codes. Wait a few minutes and try again.');
    const parent = deps.confirmParent(req, body.parentPin);
    expireOld();
    const code = normaliseCode(body.code);
    const r = code.length === 8 ? (db.prepare(`SELECT * FROM devices WHERE pair_code_hash = ? AND status = 'pending'`).get(sha256(code)) as DeviceRow | undefined) : undefined;
    // Not one of this household's own codes: on Homewick Cloud, a wall display's code from start.homewick.app.
    if (!r && body.kind === 'display' && code.length === 8 && app.config.cloud) {
      if (tooMany(`start:${key}`, 10, 3_600_000)) throw httpError(429, 'too_many_requests', 'Too many displays paired in a short time. Try again later.');
      return startPairing(req, parent, { name: body.name ?? 'Wall display', displayLinkId: body.displayLinkId ?? null, place: body.place ?? null });
    }
    if (!r) {
      const m = codeMisses.get(key) ?? { n: 0, until: 0 };
      m.n += 1;
      if (m.n >= 5) {
        m.n = 0;
        m.until = Date.now() + 5 * 60_000;
      }
      codeMisses.set(key, m);
      throw httpError(404, 'bad_code', 'That code was not recognised. Check it, or start again on the new device.');
    }
    codeMisses.delete(key);
    let displayLinkId: string | null = null;
    if (body.kind === 'display') {
      if (body.displayLinkId) {
        if (!db.prepare('SELECT 1 FROM display_links WHERE id = ?').get(body.displayLinkId)) throw notFound('No such display settings');
        displayLinkId = body.displayLinkId;
      } else {
        displayLinkId = newId();
        db.prepare('INSERT INTO display_links (id, name, key_hash, created_at, config) VALUES (?, ?, ?, ?, ?)').run(displayLinkId, body.name ?? 'Wall display', sha256(randomToken()), nowIso(), newConfig(body.place));
      }
    }
    decide(r, 'approved', parent.id, { name: body.name, kind: body.kind, displayLinkId });
    deps.activity(req, {
      action: 'device-approved',
      recordType: 'device',
      recordId: r.id,
      summary: `${parent.name} paired ${body.kind === 'display' ? `the wall display "${body.name ?? 'Wall display'}"` : (body.name ?? describeDevice(r.user_agent).device)} with a code`,
    });
    app.bus.publish('members');
    return toView(store.byId(r.id)!, req.homewickDevice?.id ?? null);
  });

  app.patch<{ Params: { id: string } }>('/api/security/devices/:id', { config: { admin: true } }, async (req): Promise<TrustedDevice> => {
    memberOnly(req);
    const body = parse(z.object({ name: nameSchema }), req.body);
    const r = store.byId(req.params.id);
    if (!r || r.status !== 'approved') throw notFound('No such device');
    db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(body.name, r.id);
    app.bus.publish('members');
    return toView(store.byId(r.id)!, req.homewickDevice?.id ?? null);
  });

  const revokeOne = (req: FastifyRequest, r: DeviceRow, by: { id: ID; name: string }) => {
    const sessions = (db.prepare('SELECT id FROM sessions WHERE device_id = ?').all(r.id) as { id: string }[]).map((s) => s.id);
    store.revoke(r.id, by.id);
    deps.dropSessions(sessions);
    deps.activity(req, { action: 'device-revoked', recordType: 'device', recordId: r.id, summary: `${by.name} removed ${label(r)} from the trusted devices` });
  };

  app.post<{ Params: { id: string } }>('/api/security/devices/:id/revoke', { config: { admin: true } }, async (req) => {
    memberOnly(req);
    const body = parse(z.object({ parentPin: z.string().max(12) }), req.body);
    const r = store.byId(req.params.id);
    if (!r || r.status !== 'approved') throw notFound('No such device');
    if (r.id === req.homewickDevice?.id) throw badRequest('This is the device you are using. Sign out here, or remove it from another trusted device.');
    const parent = deps.confirmParent(req, body.parentPin);
    revokeOne(req, r, parent);
    app.bus.publish('members');
    return { ok: true };
  });

  app.post('/api/security/devices/revoke-others', { config: { admin: true } }, async (req) => {
    memberOnly(req);
    const body = parse(z.object({ parentPin: z.string().max(12), includeDisplays: z.boolean().optional() }), req.body);
    const parent = deps.confirmParent(req, body.parentPin);
    const current = req.homewickDevice?.id ?? '';
    const rows = (db.prepare(`SELECT * FROM devices WHERE status = 'approved' AND id != ?`).all(current) as DeviceRow[]).filter((r) => body.includeDisplays !== false || r.kind !== 'display');
    for (const r of rows) revokeOne(req, r, parent);
    app.bus.publish('members');
    return { ok: true, revoked: rows.length };
  });

  /* ───────────── The asking device's own view ───────────── */

  const standing: Trust['standing'] = (req, reply) => {
    const trusted = req.homewickDevice;
    if (trusted) {
      // The app asks for its standing whenever it starts: the device's cookie is sent again with its full life,
      // so a device in regular use stays trusted and one left unused for 400 days has to be approved again.
      store.renew(req, reply);
      return { status: 'approved', kind: trusted.kind, via: trusted.requested_via, expiresAt: null };
    }
    const token = req.cookies[REQUEST_COOKIE] ?? req.cookies[LEGACY_REQUEST_COOKIE];
    if (!token || token.length > 100) return { status: 'none' };
    expireOld();
    const r = db.prepare('SELECT * FROM devices WHERE request_hash = ?').get(sha256(token)) as DeviceRow | undefined;
    if (!r) {
      reply.clearCookie(REQUEST_COOKIE, { path: '/' });
      reply.clearCookie(LEGACY_REQUEST_COOKIE, { path: '/' });
      return { status: 'none' };
    }
    if (r.status === 'approved' && !r.token_hash) {
      // Collect the credential, once: the request token is spent in the same statement.
      const spent = db.prepare('UPDATE devices SET request_hash = NULL WHERE id = ? AND request_hash = ? AND token_hash IS NULL').run(r.id, r.request_hash);
      if (spent.changes !== 1) return { status: 'none' };
      store.issue(req, reply, r.id);
      reply.clearCookie(REQUEST_COOKIE, { path: '/' });
      reply.clearCookie(LEGACY_REQUEST_COOKIE, { path: '/' });
      const row = store.byId(r.id)!;
      req.homewickDevice = row;
      if (row.kind === 'display') deps.startDisplaySession(req, reply, row);
      // They already proved who they are when asking (their link, or name and PIN): no second sign-in.
      else if (row.requested_by && (row.requested_via === 'invite' || row.requested_via === 'sign-in')) deps.startMemberSession(req, reply, row);
      deps.activity(req, { action: 'device-joined', recordType: 'device', recordId: row.id, summary: `${label(row)} is now a trusted device`, memberId: null });
      // Only now does it show in the admins' list.
      app.bus.publish('members');
      return { status: 'approved', kind: row.kind, via: row.requested_via, expiresAt: null };
    }
    if (r.status !== 'pending') {
      // Rejected, expired or revoked: say so once, then forget the request.
      reply.clearCookie(REQUEST_COOKIE, { path: '/' });
      reply.clearCookie(LEGACY_REQUEST_COOKIE, { path: '/' });
      db.prepare('UPDATE devices SET request_hash = NULL WHERE id = ?').run(r.id);
    }
    return trustOf(r);
  };

  return {
    standing,
    expireOld,
    cancelRequestsOf(memberId) {
      // The request token is kept, so the asking device is told once that its request ran out (see `standing`).
      const res = db
        .prepare(
          `UPDATE devices SET status = 'expired', pair_code_hash = NULL
           WHERE requested_by = ? AND requested_via IN ('sign-in', 'invite') AND (status = 'pending' OR (status = 'approved' AND token_hash IS NULL))`,
        )
        .run(memberId);
      if (!res.changes) return;
      deviceWait.look();
      app.bus.publish('members');
    },
    adoptMigrated(req, reply, device) {
      const token = randomToken();
      const res = db.prepare(`UPDATE devices SET request_hash = ? WHERE id = ? AND status = 'pending' AND requested_via = 'migrated' AND request_hash IS NULL`).run(sha256(token), device.id);
      if (res.changes !== 1) return;
      // The request cookie lasts as long as the transition, so the browser can still collect its credential at the end of it.
      store.setCookie(req, reply, REQUEST_COOKIE, token, MIGRATION_DAYS + 1);
      // This request's own `standing` reads it straight away.
      req.cookies[REQUEST_COOKIE] = token;
      deps.activity(req, {
        action: 'device-requested',
        recordType: 'device',
        recordId: device.id,
        summary: `${label(device)}${memberName(device.requested_by) ? ` (${memberName(device.requested_by)})` : ''}, signed in before trusted devices, is waiting for an admin to approve it`,
        memberId: device.requested_by,
      });
      notifyAdmins(device);
    },
    verifyMigrated(device, memberId) {
      const now = nowIso();
      db.prepare(`UPDATE devices SET decided_by = ?, decided_at = ?, expires_at = NULL WHERE id = ? AND requested_via = 'migrated' AND status = 'approved' AND decided_at IS NULL`).run(memberId, now, device.id);
      deps.activity(null, { action: 'device-approved', recordType: 'device', recordId: device.id, summary: `${memberName(memberId) ?? 'An admin'} confirmed their PIN on ${label(device)}, signed in before trusted devices: it stays trusted`, memberId });
      app.bus.publish('members');
    },
    ensureCanRequest(req) {
      expireOld();
      if (pendingCount() >= MAX_PENDING) throw httpError(429, 'too_many_requests', 'Too many requests are waiting. Try again later.');
      const key = `req:${clientKey(String(req.ip ?? ''))}`;
      if (atLimit(key, 10, 3_600_000)) throw networkLimit(key, 10, 3_600_000);
    },
    request(req, reply, opts) {
      expireOld();
      const pending = pendingCount();
      if (pending >= MAX_PENDING) throw httpError(429, 'too_many_requests', 'Too many requests are waiting. Try again later.');
      const key = `req:${clientKey(String(req.ip ?? ''))}`;
      if (tooMany(key, 10, 3_600_000)) throw networkLimit(key, 10, 3_600_000);
      const row = insertPending(req, reply, { ...opts, minutes: opts.minutes ?? REQUEST_MINUTES });
      deps.activity(req, {
        action: 'device-requested',
        recordType: 'device',
        recordId: row.id,
        summary: `${opts.kind === 'display' ? 'A wall display' : describeDevice(row.user_agent).device} asked to be trusted (${opts.via === 'display-link' ? 'old wall display link' : opts.via === 'invite' ? 'invite link' : opts.via})`,
        memberId: opts.requestedBy,
      });
      notifyAdmins(row);
      return trustOf(row);
    },
    approveHere(req, reply, opts) {
      const now = nowIso();
      const id = newId();
      db.prepare(
        `INSERT INTO devices (id, kind, name, user_agent, status, requested_by, requested_via, network, requested_at, decided_by, decided_at, approved_at, last_active_at)
         VALUES (?, ?, '', ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, opts.kind ?? 'member', String(req.headers['user-agent'] ?? '').slice(0, 300), opts.requestedBy, opts.via, networkOf(String(req.ip ?? '')), now, opts.via === 'demo' ? null : opts.requestedBy, now, now, now);
      store.issue(req, reply, id);
      const row = store.byId(id)!;
      req.homewickDevice = row;
      return row;
    },
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    /** The approved device this request came from (its `hearth_device` cookie), or null. */
    homewickDevice: DeviceRow | null;
  }
}
