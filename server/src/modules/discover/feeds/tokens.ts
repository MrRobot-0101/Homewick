import crypto from 'node:crypto';
import type Database from 'better-sqlite3';

/**
 * Secret tokens for Discover's ICS feeds (`discover_feed_tokens`). One household token for the shared feeds
 * (Local Events, per-category, and the offers area's feeds), and one per member for their personalised feed.
 * Revoking marks the token dead at once and a new one is issued on request. Compared in constant time.
 */

const newToken = (): string => crypto.randomBytes(24).toString('base64url');
const digest = (s: string) => crypto.createHash('sha256').update(s).digest();

export interface FeedTokenRow {
  token: string;
  kind: 'household' | 'member';
  memberId: string | null;
  createdAt: string;
}

export class FeedTokens {
  constructor(private readonly db: Database.Database) {}

  private active(kind: 'household' | 'member', memberId: string | null): FeedTokenRow | null {
    const r = (
      memberId
        ? this.db.prepare('SELECT * FROM discover_feed_tokens WHERE kind = ? AND member_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1').get(kind, memberId)
        : this.db.prepare('SELECT * FROM discover_feed_tokens WHERE kind = ? AND member_id IS NULL AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1').get(kind)
    ) as { token: string; kind: 'household' | 'member'; member_id: string | null; created_at: string } | undefined;
    return r ? { token: r.token, kind: r.kind, memberId: r.member_id, createdAt: r.created_at } : null;
  }

  /**
   * The household token: made the first time it is asked for. Null once an admin has turned the household links off
   * (every household token revoked and none live); `rotate('household', null, true)` turns them back on.
   */
  household(): FeedTokenRow | null {
    const live = this.active('household', null);
    if (live) return live;
    const ever = this.db.prepare(`SELECT 1 FROM discover_feed_tokens WHERE kind = 'household' AND member_id IS NULL LIMIT 1`).get();
    return ever ? null : this.issue('household', null);
  }

  /** The live household token, if any, without making one. */
  liveHousehold(): FeedTokenRow | null {
    return this.active('household', null);
  }

  /** Every person's live personal token. */
  liveMembers(): FeedTokenRow[] {
    return (
      this.db.prepare(`SELECT token, kind, member_id, created_at FROM discover_feed_tokens WHERE kind = 'member' AND revoked_at IS NULL ORDER BY created_at`).all() as {
        token: string;
        kind: 'member';
        member_id: string;
        created_at: string;
      }[]
    ).map((r) => ({ token: r.token, kind: r.kind, memberId: r.member_id, createdAt: r.created_at }));
  }

  member(memberId: string): FeedTokenRow | null {
    return this.active('member', memberId);
  }

  issue(kind: 'household' | 'member', memberId: string | null): FeedTokenRow {
    const row = { token: newToken(), kind, memberId, createdAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO discover_feed_tokens (token, kind, member_id, created_at) VALUES (?, ?, ?, ?)').run(row.token, kind, memberId, row.createdAt);
    return row;
  }

  /** Revoke every live token of this kind (and member), then issue a fresh one unless `reissue` is false. */
  rotate(kind: 'household' | 'member', memberId: string | null, reissue = true): FeedTokenRow | null {
    const at = new Date().toISOString();
    if (memberId) this.db.prepare('UPDATE discover_feed_tokens SET revoked_at = ? WHERE kind = ? AND member_id = ? AND revoked_at IS NULL').run(at, kind, memberId);
    else this.db.prepare('UPDATE discover_feed_tokens SET revoked_at = ? WHERE kind = ? AND member_id IS NULL AND revoked_at IS NULL').run(at, kind);
    return reissue ? this.issue(kind, memberId) : null;
  }

  /** The live token row matching `given`, or null. Records when it was last used. */
  verify(given: string): FeedTokenRow | null {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(given)) return null;
    const rows = this.db.prepare('SELECT token, kind, member_id, created_at FROM discover_feed_tokens WHERE revoked_at IS NULL').all() as {
      token: string;
      kind: 'household' | 'member';
      member_id: string | null;
      created_at: string;
    }[];
    const g = digest(given);
    for (const r of rows) {
      if (crypto.timingSafeEqual(g, digest(r.token))) {
        this.db.prepare('UPDATE discover_feed_tokens SET last_used_at = ? WHERE token = ?').run(new Date().toISOString(), r.token);
        return { token: r.token, kind: r.kind, memberId: r.member_id, createdAt: r.created_at };
      }
    }
    return null;
  }
}
