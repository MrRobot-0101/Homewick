/**
 * What the person who runs the server can do from its command line (src/cli.ts), and nothing a web route offers.
 *
 * Both actions prove control of the server, not knowledge of the household's address:
 *   - `recoveryLink`: a one-time recovery link for a family admin (30 minutes, one use). The device it is opened
 *     on becomes trusted and the admin chooses a new PIN, so a household whose parents have lost every trusted
 *     device can get back in. Same link as `reset-pin` makes for an admin.
 *   - `resetDevices`: every trusted phone, computer (and, unless kept, wall display) stops being trusted and
 *     everyone is signed out. Waiting requests end, and links not yet used stop working. Afterwards an admin needs a recovery link to get back in
 *     and approve everyone else's devices again. Used when a household moves to a new address (devices trusted
 *     at the old one never count at the new one) or when a lost or stolen device may still be trusted.
 *
 * The household's activity log notes each action (for admins), so the family can see what was done.
 */
import type Database from 'better-sqlite3';
import { createResetLink, RECOVERY_MINUTES } from './auth.js';
import { newId, nowIso } from './util.js';

export class OperatorError extends Error {
  constructor(
    readonly code: 'unknown_member' | 'ambiguous_member' | 'not_admin' | 'no_public_url' | 'bad_origin' | 'no_household',
    message: string,
  ) {
    super(message);
  }
}

export interface OperatorMember {
  id: string;
  name: string;
  role: string;
  hasPin: boolean;
}

/** Who did it, as the household's activity log shows it. */
export type OperatorActor = 'command-line' | 'cloud-support';
const actorLabel = (by: OperatorActor) => (by === 'cloud-support' ? 'Homewick Cloud support' : 'the server’s command line');

export function listMembers(db: Database.Database): OperatorMember[] {
  const rows = db.prepare('SELECT id, name, role, pin_hash FROM members ORDER BY created_at').all() as { id: string; name: string; role: string; pin_hash: string | null }[];
  return rows.map((r) => ({ id: r.id, name: r.name, role: r.role, hasPin: Boolean(r.pin_hash) }));
}

/**
 * The one member `query` names: their id, or their whole name (any case). A part of a name is not enough here:
 * a recovery link for the wrong person is worse than a second try.
 */
export function findMember(db: Database.Database, query: string): OperatorMember {
  const q = query.trim();
  const members = listMembers(db);
  if (!members.length) throw new OperatorError('no_household', 'This Homewick has not been set up yet: there is nobody in it.');
  const byId = members.filter((m) => m.id === q);
  if (byId.length === 1) return byId[0]!;
  const byName = members.filter((m) => m.name.trim().toLowerCase() === q.toLowerCase());
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) throw new OperatorError('ambiguous_member', `More than one person is called "${q}". Use their id instead (see "members --json").`);
  throw new OperatorError('unknown_member', `Nobody in this household is called "${q}" or has that id.`);
}

/** `https://host[:port]` with no path, or a clear refusal. */
export function cleanOrigin(origin: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new OperatorError('bad_origin', 'The address must look like https://kate.homewick.app');
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) {
    throw new OperatorError('bad_origin', 'The address must look like https://kate.homewick.app (no path).');
  }
  return url.origin;
}

export interface RecoveryLinkResult {
  url: string;
  expiresAt: string;
  minutes: number;
  member: { id: string; name: string };
}

/**
 * A one-time recovery link for a family admin. Refuses anyone who is not an admin: the link trusts the device it
 * is opened on without a parent, which only a parent may have. Any earlier unused reset or recovery link for
 * them stops working.
 */
export function recoveryLink(db: Database.Database, query: string, origin: string, by: OperatorActor = 'command-line'): RecoveryLinkResult {
  const member = findMember(db, query);
  if (member.role !== 'admin') throw new OperatorError('not_admin', `${member.name} is not a family admin. A recovery link is only for admins; an admin can send anyone else a PIN reset link from Settings.`);
  if (!origin) throw new OperatorError('no_public_url', 'Homewick does not know its own address. Set PUBLIC_URL, or give it with --origin https://…');
  const link = createResetLink(db, member.id, cleanOrigin(origin), 'recovery');
  note(db, { action: 'recovery-link', recordType: 'member', recordId: member.id, summary: `A recovery link for ${member.name} was made by ${actorLabel(by)}` });
  return { url: link.url, expiresAt: link.expiresAt, minutes: RECOVERY_MINUTES, member: { id: member.id, name: member.name } };
}

export interface ResetDevicesResult {
  revoked: number;
  keptDisplays: number;
  expiredRequests: number;
  signedOut: number;
}

/**
 * Every approved device stops being trusted (wall displays too, unless `keepDisplays`), every waiting request
 * and unused link ends, and everyone is signed out. Rows are kept, marked revoked, as when an admin removes a device. Sessions
 * are checked against the database on every request, so a running Homewick notices at once.
 */
export function resetDevices(db: Database.Database, opts: { keepDisplays?: boolean; by?: OperatorActor } = {}): ResetDevicesResult {
  const now = nowIso();
  return db.transaction((): ResetDevicesResult => {
    const keep = opts.keepDisplays ? `AND kind != 'display'` : '';
    const revoked = db
      .prepare(`UPDATE devices SET status = 'revoked', decided_by = NULL, decided_at = ?, token_hash = NULL, request_hash = NULL, pair_code_hash = NULL WHERE status = 'approved' ${keep}`)
      .run(now).changes;
    const expiredRequests = db.prepare(`UPDATE devices SET status = 'expired', request_hash = NULL, pair_code_hash = NULL WHERE status = 'pending'`).run().changes;
    // Invite, PIN reset and recovery links not yet used stop working too. A recovery link made after this is unaffected.
    db.prepare('UPDATE invites SET expires_at = ? WHERE used_at IS NULL').run(new Date(Date.parse(now) - 1000).toISOString());
    // Kept wall displays keep only their own display session; nobody stays signed in anywhere.
    const signedOut = db
      .prepare(
        opts.keepDisplays
          ? `DELETE FROM sessions WHERE display_link_id IS NULL OR device_id IS NULL OR device_id NOT IN (SELECT id FROM devices WHERE status = 'approved')`
          : `DELETE FROM sessions`,
      )
      .run().changes;
    const keptDisplays = opts.keepDisplays ? (db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE status = 'approved' AND kind = 'display'`).get() as { n: number }).n : 0;
    note(db, {
      action: 'devices-reset',
      recordType: 'device',
      recordId: null,
      summary: `Devices reset by ${actorLabel(opts.by ?? 'command-line')}: ${revoked} trusted ${revoked === 1 ? 'device' : 'devices'} removed${keptDisplays ? `, ${keptDisplays} wall ${keptDisplays === 1 ? 'display' : 'displays'} kept` : ''}, everyone signed out`,
    });
    return { revoked, keptDisplays, expiredRequests, signedOut };
  })();
}

/** An admins-only line in the household's activity log (the running server is not involved, so written here). */
function note(db: Database.Database, entry: { action: string; recordType: string; recordId: string | null; summary: string }): void {
  const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'platform_activity'`).get();
  if (!exists) return;
  db.prepare(
    `INSERT INTO platform_activity (id, at, member_id, via_display, module, action, record_type, record_id, summary, changes, url, admin_only, adult_only, hidden_from, member_ids)
     VALUES (?, ?, NULL, 0, 'auth', ?, ?, ?, ?, '[]', NULL, 1, 1, '[]', '[]')`,
  ).run(newId(), nowIso(), entry.action, entry.recordType, entry.recordId, entry.summary);
}
