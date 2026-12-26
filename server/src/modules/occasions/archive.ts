/**
 * Presents (and notes) of people who have left the household.
 *
 * When a member is removed, the presents planned FOR them are not deleted: they stay in `occasions_gifts`,
 * where every list, count and sum already leaves them out (their recipient is not a member any more), and
 * this file lets grown-ups see them and delete them for good. An admin can delete everything kept for that
 * person in one go — a privacy request: their presents, the budgets for them, and the notes about them.
 *
 * Their name is noted as they leave (the members row is gone by the time the area is told), in
 * `occasions_former`, which is also the archive's own id: the old member id is never sent to anyone.
 */
import type { FastifyInstance } from 'fastify';
import type { ArchivedGift, FormerMemberArchive, GiftStatus, ID } from '@homewick/shared';
import { forbidden, newId, notFound, nowIso } from '../../core/util.js';
import { FILE_RECORD } from '../attachments/index.js';
import { GIFT_FILES, GIFT_STATUSES, GIFT_TRASH, type BudgetRow, type GiftRow } from './gifts.js';
import { nameOf, type NoteRow, type NoteStore } from './notes.js';
import { OCCASION_TRASH, type OccasionStore } from './occasions.js';
import { activity } from './platform.js';
import { jsonStrings, memberViewer, type Viewer } from './state.js';
import { WISH_TRASH } from './wishlists.js';

interface FormerRow {
  id: string;
  member_id: string;
  name: string;
  removed_at: string;
}

const FORMER = 'Former member';

export interface ArchiveStore {
  /** Make sure everyone who has left and has something kept has an archive entry. Returns how many were added. */
  settle(): number;
}

export function registerArchive(app: FastifyInstance, occasions: OccasionStore, notes: NoteStore): ArchiveStore {
  const db = app.db;
  const q = {
    formers: db.prepare('SELECT * FROM occasions_former ORDER BY removed_at DESC, rowid DESC'),
    former: db.prepare('SELECT * FROM occasions_former WHERE id = ?'),
    note: db.prepare(
      `INSERT INTO occasions_former (id, member_id, name, removed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(member_id) DO UPDATE SET name = excluded.name, removed_at = excluded.removed_at`,
    ),
    ensure: db.prepare('INSERT OR IGNORE INTO occasions_former (id, member_id, name, removed_at) VALUES (?, ?, ?, ?)'),
    removeFormer: db.prepare('DELETE FROM occasions_former WHERE id = ?'),
    giftsFor: db.prepare("SELECT * FROM occasions_gifts WHERE recipient_type = 'member' AND recipient_id = ? ORDER BY created_at, rowid"),
    gift: db.prepare("SELECT * FROM occasions_gifts WHERE id = ? AND recipient_type = 'member'"),
    removeGift: db.prepare('DELETE FROM occasions_gifts WHERE id = ?'),
    giftRecipients: db.prepare("SELECT DISTINCT recipient_id FROM occasions_gifts WHERE recipient_type = 'member'"),
    removeBudgetsFor: db.prepare("DELETE FROM occasions_budgets WHERE (recipient_type = 'member' AND recipient_id = ?) OR occasion_id = ?"),
    removeOverride: db.prepare('DELETE FROM occasions_overrides WHERE occasion_id = ?'),
    removeNote: db.prepare('DELETE FROM occasions_notes WHERE id = ?'),
  };

  const memberIds = (): Set<ID> => new Set(app.listMembers().map((m) => m.id));

  /*
   * Note the name of someone who is being removed, before core deletes their row. Hooks added here apply to
   * core's own route; only an admin's request is noted, and the note means nothing unless they really go
   * (`settle` and the routes only ever look at people who are no longer members).
   */
  app.addHook('preHandler', async (req) => {
    if (req.method !== 'DELETE' || req.routeOptions.url !== '/api/members/:id' || req.auth?.role !== 'admin') return;
    const id = (req.params as { id?: string }).id;
    const member = id ? app.listMembers().find((m) => m.id === id) : undefined;
    if (member) q.note.run(newId(), member.id, member.name, nowIso());
  });

  /** Notes about someone: their birthday's notes, and notes kept from them. */
  const notesAbout = (memberId: ID, all: NoteRow[]): NoteRow[] =>
    all.filter((n) => n.occasion_id === `birthday-m-${memberId}` || (n.visibility === 'adults-except' && jsonStrings(n.about_ids).includes(memberId)));

  function settle(): number {
    const known = memberIds();
    let added = 0;
    const gone = new Set<ID>();
    for (const r of q.giftRecipients.all() as { recipient_id: string }[]) if (!known.has(r.recipient_id)) gone.add(r.recipient_id);
    for (const n of notes.allRows()) {
      if (n.occasion_id.startsWith('birthday-m-') && !known.has(n.occasion_id.slice('birthday-m-'.length))) gone.add(n.occasion_id.slice('birthday-m-'.length));
    }
    for (const id of gone) added += q.ensure.run(newId(), id, FORMER, nowIso()).changes;
    return added;
  }

  /** May this grown-up see a kept present? The same rule as ever, less the recipient (who has gone). */
  const canSee = (row: GiftRow, viewer: Viewer): boolean =>
    viewer.isAdult && viewer.memberId !== null && !jsonStrings(row.hidden_from).includes(viewer.memberId);

  function toArchived(row: GiftRow): ArchivedGift {
    const occasion = row.occasion_id ? occasions.get(row.occasion_id) : undefined;
    return {
      id: row.id,
      name: row.name,
      occasion: occasion?.title ?? null,
      year: row.year,
      price: row.price,
      status: (GIFT_STATUSES as readonly string[]).includes(row.status) ? (row.status as GiftStatus) : 'idea',
      createdAt: row.created_at,
    };
  }

  const dropFiles = (id: ID) => app.services.attachments?.removeFor(GIFT_FILES, id);

  /**
   * What is waiting in Recently deleted about someone who has left goes too: their presents (with any files deleted
   * from those) and wishlist items, and the notes and budgets about them kept with a deleted occasion.
   */
  async function forgetDeleted(memberId: ID, giftIds: ID[]): Promise<void> {
    const trash = app.services.trash;
    if (!trash?.forget) return;
    const theirs = new Set(giftIds);
    await trash.forget(GIFT_TRASH, (snapshot) => {
      const gift = (snapshot as { gift?: GiftRow } | null)?.gift;
      if (gift?.recipient_type !== 'member' || gift.recipient_id !== memberId) return undefined;
      theirs.add(gift.id);
      return null;
    });
    await trash.forget(FILE_RECORD, (snapshot) => {
      const row = (snapshot as { row?: { owner_type: string; owner_id: string } } | null)?.row;
      return row?.owner_type === GIFT_FILES && theirs.has(row.owner_id) ? null : undefined;
    });
    await trash.forget(WISH_TRASH, (snapshot) => ((snapshot as { item?: { member_id: string } } | null)?.item?.member_id === memberId ? null : undefined));
    await trash.forget(OCCASION_TRASH, (snapshot) => {
      const s = snapshot as { notes?: NoteRow[]; links?: { budgets?: BudgetRow[] } } | null;
      const about = new Set(notesAbout(memberId, s?.notes ?? []));
      const budgets = s?.links?.budgets ?? [];
      const keptBudgets = budgets.filter((b) => b.recipient_type !== 'member' || b.recipient_id !== memberId);
      if (!about.size && keptBudgets.length === budgets.length) return undefined;
      return { ...s, notes: (s!.notes ?? []).filter((n) => !about.has(n)), links: { ...s!.links, budgets: keptBudgets } };
    });
  }

  app.get('/api/occasions/archive', { config: { adult: true } }, async (req): Promise<FormerMemberArchive[]> => {
    const viewer = memberViewer(req);
    settle();
    const known = memberIds();
    const allNotes = notes.allRows();
    const out: FormerMemberArchive[] = [];
    for (const f of q.formers.all() as FormerRow[]) {
      if (known.has(f.member_id)) continue;
      const gifts = (q.giftsFor.all(f.member_id) as GiftRow[]).filter((g) => canSee(g, viewer)).map(toArchived);
      // Only notes this grown-up could read count: not one kept from them, by the note or by what its occasion is about.
      const noteCount = notesAbout(f.member_id, allNotes).filter((n) => {
        const occasion = occasions.get(n.occasion_id);
        if (occasion) return notes.canSee(n, occasion, viewer);
        // The former member's own birthday has gone with them: the note's own rules still apply.
        return n.created_by === viewer.memberId || (!(n.visibility === 'adults-except' && jsonStrings(n.about_ids).includes(viewer.memberId!)) && !jsonStrings(n.kept_from).includes(viewer.memberId!));
      }).length;
      if (!gifts.length && !noteCount) continue;
      out.push({ id: f.id, name: f.name, removedAt: f.removed_at, gifts, noteCount });
    }
    return out;
  });

  /** "Delete for good": one kept present, by a grown-up who could see it. Not to Recently deleted — it is the second delete. */
  app.delete('/api/occasions/archive/gifts/:giftId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const viewer = memberViewer(req);
    const row = q.gift.get((req.params as { giftId: string }).giftId) as GiftRow | undefined;
    if (!row || memberIds().has(row.recipient_id) || !canSee(row, viewer)) throw notFound('No such present');
    q.removeGift.run(row.id);
    dropFiles(row.id);
    activity(app, {
      action: 'deleted',
      recordType: 'occasions.gift',
      recordId: row.id,
      summary: `${nameOf(app, viewer.memberId)} deleted a present kept for a former member, for good`,
      url: '/occasions/former',
      actor: req,
      adultOnly: true,
      hiddenFrom: jsonStrings(row.hidden_from),
    });
    app.bus.publish('occasions');
    return { ok: true };
  });

  /** A privacy request: everything kept for someone who has left — presents (and their files), budgets and notes. */
  app.delete('/api/occasions/archive/:id', { config: { admin: true } }, async (req): Promise<{ removed: number }> => {
    const viewer = memberViewer(req);
    const f = q.former.get((req.params as { id: string }).id) as FormerRow | undefined;
    if (!f || memberIds().has(f.member_id)) throw notFound('Nothing is kept for that person');
    if (!viewer.isAdult) throw forbidden();
    let removed = 0;
    const gifts = q.giftsFor.all(f.member_id) as GiftRow[];
    db.transaction(() => {
      for (const g of gifts) removed += q.removeGift.run(g.id).changes;
      for (const n of notesAbout(f.member_id, notes.allRows())) removed += q.removeNote.run(n.id).changes;
      q.removeBudgetsFor.run(f.member_id, `birthday-m-${f.member_id}`);
      q.removeOverride.run(`birthday-m-${f.member_id}`);
      q.removeFormer.run(f.id);
    })();
    for (const g of gifts) dropFiles(g.id);
    await forgetDeleted(f.member_id, gifts.map((g) => g.id));
    // No name: this is the record of a privacy deletion.
    activity(app, {
      action: 'deleted',
      recordType: 'occasions.archive',
      recordId: f.id,
      summary: `${nameOf(app, viewer.memberId)} deleted everything kept in Occasions for a former member, for good`,
      url: '/occasions/former',
      actor: req,
      adminOnly: true,
    });
    app.bus.publish('occasions');
    return { removed };
  });

  return { settle };
}
