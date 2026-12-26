/**
 * The family bucket list: things to do together, with hearts from whoever fancies them.
 * Everyone can add and vote, children included; wall displays can read it, without its notes.
 * Adults can change, tick off or remove anything; a child only what they suggested themselves.
 * A removed item waits in Recently deleted, with its hearts and photos.
 * A date a child picks reminds the grown-ups only, until one of them agrees it.
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { BucketCategory, BucketListItem, BucketSeason, ID } from '@homewick/shared';
import { badRequest, forbidden, newId, notFound, nowIso, parse } from '../../core/util.js';
import { isRealDate } from './dates.js';
import { nameOf } from './notes.js';
import { activity, toTrash, type TrashRegistration } from './platform.js';
import { memberViewer, todayFor, toViewer, viewerOf, type Viewer } from './state.js';

/** Owner type for photos of the day. Guarded in index.ts: a grown-up, or the child who suggested it, can change them. */
export const BUCKET_FILES = 'occasions.bucket';
/** Recently deleted: a bucket-list item. */
export const BUCKET_TRASH = 'occasions.bucket';
export const BUCKET_CATEGORIES = ['adventure', 'days-out', 'travel', 'outdoors', 'food', 'make', 'learn', 'at-home', 'other'] as const;
const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;

interface BucketRow {
  id: string;
  title: string;
  category: string;
  suggested_by: string | null;
  notes: string;
  target_date: string | null;
  target_season: string | null;
  target_year: number | null;
  done_on: string | null;
  done_notes: string;
  created_at: string;
  /** 0 while a date a child picked waits for a grown-up. */
  target_confirmed: number;
}

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const fields = {
  title: z.string().trim().min(1, 'say what it is').max(120),
  category: z.enum(BUCKET_CATEGORIES),
  notes: z.string().trim().max(1000),
  targetDate: isoDate.nullable(),
  targetSeason: z.enum(SEASONS).nullable(),
  targetYear: z.number().int().min(2000).max(2200).nullable(),
  suggestedBy: z.string().min(1).nullable(),
};
const createSchema = z.object({
  title: fields.title,
  category: fields.category.optional(),
  notes: fields.notes.optional(),
  targetDate: fields.targetDate.optional(),
  targetSeason: fields.targetSeason.optional(),
  targetYear: fields.targetYear.optional(),
  suggestedBy: fields.suggestedBy.optional(),
});
const patchSchema = z.object(fields).partial();
const voteSchema = z.object({ on: z.boolean() });
const doneSchema = z.object({ date: isoDate.optional(), notes: z.string().trim().max(1000).optional() });

export interface BucketStore {
  list(viewer: Viewer): BucketListItem[];
  /** May the viewer add, rename or remove photos on this item: an adult, or the child who suggested it. */
  canChangeFiles(id: ID, viewer: { role: Viewer['role']; memberId: ID | null }): boolean;
  /** Whether the item is on the list (one in Recently deleted is not). */
  exists(id: ID): boolean;
  /** Recently-deleted handlers for bucket-list items. */
  trashHandlers(): TrashRegistration[];
}

export function registerBucket(app: FastifyInstance): BucketStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM occasions_bucket ORDER BY created_at, rowid'),
    get: db.prepare('SELECT * FROM occasions_bucket WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO occasions_bucket (id, title, category, suggested_by, notes, target_date, target_season, target_year, done_on, done_notes, created_at, target_confirmed)
       VALUES (@id, @title, @category, @suggested_by, @notes, @target_date, @target_season, @target_year, @done_on, @done_notes, @created_at, @target_confirmed)`,
    ),
    update: db.prepare(
      `UPDATE occasions_bucket SET title = @title, category = @category, suggested_by = @suggested_by, notes = @notes, target_date = @target_date,
         target_season = @target_season, target_year = @target_year, done_on = @done_on, done_notes = @done_notes, target_confirmed = @target_confirmed WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM occasions_bucket WHERE id = ?'),
    votes: db.prepare('SELECT bucket_id, member_id FROM occasions_bucket_votes'),
    votesFor: db.prepare('SELECT member_id FROM occasions_bucket_votes WHERE bucket_id = ?'),
    vote: db.prepare('INSERT OR IGNORE INTO occasions_bucket_votes (bucket_id, member_id) VALUES (?, ?)'),
    unvote: db.prepare('DELETE FROM occasions_bucket_votes WHERE bucket_id = ? AND member_id = ?'),
  };

  function toItem(r: BucketRow, votes: ID[], viewer: Viewer, known: Set<ID>): BucketListItem {
    return {
      id: r.id,
      title: r.title,
      category: (BUCKET_CATEGORIES as readonly string[]).includes(r.category) ? (r.category as BucketCategory) : 'other',
      suggestedBy: r.suggested_by && known.has(r.suggested_by) ? r.suggested_by : null,
      // Visitors may be near a wall display: what the family wrote is never sent to one (as with trips and events).
      notes: viewer.isDisplay ? '' : r.notes,
      targetDate: r.target_date,
      targetConfirmed: r.target_date === null || r.target_confirmed === 1,
      targetSeason: (SEASONS as readonly string[]).includes(r.target_season ?? '') ? (r.target_season as BucketSeason) : null,
      targetYear: r.target_year,
      votes,
      votedByMe: viewer.memberId !== null && votes.includes(viewer.memberId),
      doneOn: r.done_on,
      doneNotes: viewer.isDisplay ? '' : r.done_notes,
      createdAt: r.created_at,
    };
  }

  function list(viewer: Viewer): BucketListItem[] {
    const known = new Set(app.listMembers().map((m) => m.id));
    const votes = new Map<ID, ID[]>();
    for (const v of q.votes.all() as { bucket_id: string; member_id: string }[]) {
      const l = votes.get(v.bucket_id);
      if (l) l.push(v.member_id);
      else votes.set(v.bucket_id, [v.member_id]);
    }
    const items = (q.all.all() as BucketRow[]).map((r) => toItem(r, votes.get(r.id) ?? [], viewer, known));
    // To do first (most hearts, then oldest); then the done wall, newest first.
    return items.sort((a, b) => {
      if ((a.doneOn === null) !== (b.doneOn === null)) return a.doneOn === null ? -1 : 1;
      if (a.doneOn !== null && b.doneOn !== null) return b.doneOn.localeCompare(a.doneOn) || a.title.localeCompare(b.title);
      return b.votes.length - a.votes.length || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
    });
  }

  const getRow = (id: ID): BucketRow => {
    const row = q.get.get(id) as BucketRow | undefined;
    if (!row) throw notFound('No such bucket-list item');
    return row;
  };
  const one = (id: ID, viewer: Viewer): BucketListItem => {
    const row = getRow(id);
    return toItem(row, (q.votesFor.all(id) as { member_id: string }[]).map((v) => v.member_id), viewer, new Set(app.listMembers().map((m) => m.id)));
  };
  const changed = (dated: boolean) => {
    app.bus.publish('occasions');
    if (dated) app.bus.publish('agenda');
  };
  const requireOwnOrAdult = (row: BucketRow, viewer: Viewer) => {
    if (!viewer.isAdult && row.suggested_by !== viewer.memberId) throw forbidden('You can only change the things you suggested yourself');
  };
  /** A season needs no year, a date needs no season: keep one target at most. */
  function target(input: { targetDate?: string | null; targetSeason?: string | null; targetYear?: number | null }, current?: BucketRow) {
    let date = input.targetDate === undefined ? (current?.target_date ?? null) : input.targetDate;
    let season = input.targetSeason === undefined ? (current?.target_season ?? null) : input.targetSeason;
    let year = input.targetYear === undefined ? (current?.target_year ?? null) : input.targetYear;
    if (input.targetDate) {
      season = null;
      year = null;
    } else if (input.targetSeason || input.targetYear) date = null;
    return { target_date: date, target_season: season, target_year: year };
  }
  /** A grown-up setting a date agrees it; a child's new date waits for one. Anything else leaves it as it was. */
  function confirmed(input: { targetDate?: string | null }, viewer: Viewer, current?: BucketRow): number {
    if (input.targetDate === undefined) return current?.target_confirmed ?? 1;
    if (input.targetDate === null || viewer.isAdult) return 1;
    return current && current.target_date === input.targetDate ? current.target_confirmed : 0;
  }
  const checkMember = (id: ID | null): ID | null => {
    if (id !== null && !app.listMembers().some((m) => m.id === id)) throw badRequest('suggestedBy: that person is not in this household');
    return id;
  };

  app.get('/api/occasions/bucket', async (req): Promise<BucketListItem[]> => list(viewerOf(req)));

  app.post('/api/occasions/bucket', async (req): Promise<BucketListItem> => {
    const viewer = memberViewer(req);
    const input = parse(createSchema, req.body);
    const row: BucketRow = {
      id: newId(),
      title: input.title,
      category: input.category ?? 'other',
      // A grown-up can jot down something a little one suggested; children add as themselves.
      suggested_by: viewer.isAdult && input.suggestedBy !== undefined ? checkMember(input.suggestedBy) : viewer.memberId,
      notes: input.notes ?? '',
      ...target(input),
      target_confirmed: confirmed(input, viewer),
      done_on: null,
      done_notes: '',
      created_at: nowIso(),
    };
    db.transaction(() => {
      q.insert.run(row);
      // Whoever adds it obviously fancies it.
      q.vote.run(row.id, viewer.memberId);
    })();
    changed(row.target_date !== null);
    return one(row.id, viewer);
  });

  app.patch('/api/occasions/bucket/:id', async (req): Promise<BucketListItem> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    requireOwnOrAdult(current, viewer);
    const patch = parse(patchSchema, req.body);
    const next: BucketRow = {
      ...current,
      title: patch.title ?? current.title,
      category: patch.category ?? current.category,
      suggested_by: viewer.isAdult && patch.suggestedBy !== undefined ? checkMember(patch.suggestedBy) : current.suggested_by,
      notes: patch.notes ?? current.notes,
      ...target(patch, current),
      target_confirmed: confirmed(patch, viewer, current),
    };
    q.update.run(next);
    changed(next.target_date !== current.target_date || next.target_date !== null);
    return one(next.id, viewer);
  });

  app.delete('/api/occasions/bucket/:id', async (req): Promise<{ ok: true }> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    requireOwnOrAdult(current, viewer);
    const votes = (q.votesFor.all(current.id) as { member_id: string }[]).map((v) => v.member_id);
    q.remove.run(current.id); // hearts go with it (ON DELETE CASCADE)
    // Its photos stay until it is gone for good (purged from Recently deleted). A child may put back what they took off.
    const kept = toTrash(app, { recordType: BUCKET_TRASH, recordId: current.id, title: current.title, snapshot: { item: current, votes }, actor: req, childrenMayRestore: viewer.isChild });
    if (!kept) app.services.attachments?.removeFor(BUCKET_FILES, current.id);
    activity(app, {
      action: 'deleted',
      recordType: BUCKET_TRASH,
      recordId: current.id,
      summary: `${nameOf(app, viewer.memberId)} removed “${current.title}” from the bucket list`,
      url: '/occasions/bucket',
      actor: req,
    });
    changed(current.target_date !== null);
    return { ok: true };
  });

  app.post('/api/occasions/bucket/:id/vote', async (req): Promise<BucketListItem> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    const { on } = parse(voteSchema, req.body);
    if (on) q.vote.run(current.id, viewer.memberId);
    else q.unvote.run(current.id, viewer.memberId);
    changed(false);
    return one(current.id, viewer);
  });

  app.post('/api/occasions/bucket/:id/done', async (req): Promise<BucketListItem> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    requireOwnOrAdult(current, viewer);
    const input = parse(doneSchema, req.body ?? {});
    const today = todayFor(app);
    const date = input.date ?? today;
    if (date > today) throw badRequest('date: that has not happened yet');
    q.update.run({ ...current, done_on: date, done_notes: input.notes ?? current.done_notes });
    changed(true);
    return one(current.id, viewer);
  });

  app.delete('/api/occasions/bucket/:id/done', async (req): Promise<BucketListItem> => {
    const viewer = memberViewer(req);
    const current = getRow((req.params as { id: string }).id);
    requireOwnOrAdult(current, viewer);
    // The line about how it went is kept, in case it was ticked off again by mistake.
    q.update.run({ ...current, done_on: null });
    changed(true);
    return one(current.id, viewer);
  });

  function canChangeFiles(id: ID, who: { role: Viewer['role']; memberId: ID | null }): boolean {
    const row = q.get.get(id) as BucketRow | undefined;
    if (!row || !who.memberId) return false;
    return who.role === 'admin' || who.role === 'adult' || (who.role === 'child' && row.suggested_by === who.memberId);
  }

  const exists = (id: ID): boolean => q.get.get(id) !== undefined;

  function trashHandlers(): TrashRegistration[] {
    return [
      {
        recordType: BUCKET_TRASH,
        handler: {
          restore(snapshot, by) {
            const s = (snapshot ?? {}) as { item?: BucketRow; votes?: unknown };
            const item = s.item;
            if (!item || typeof item.id !== 'string') throw badRequest('This can’t be put back');
            requireOwnOrAdult(item, toViewer(by));
            const known = new Set(app.listMembers().map((m) => m.id));
            // Same id: putting it back twice is refused by the database, never doubled.
            q.insert.run({ ...item, suggested_by: item.suggested_by && known.has(item.suggested_by) ? item.suggested_by : null });
            for (const id of Array.isArray(s.votes) ? s.votes : []) if (typeof id === 'string' && known.has(id)) q.vote.run(item.id, id);
            changed(item.target_date !== null);
          },
          purge(snapshot) {
            const id = (snapshot as { item?: BucketRow } | null)?.item?.id;
            if (typeof id === 'string' && !exists(id)) app.services.attachments?.removeFor(BUCKET_FILES, id);
          },
        },
      },
    ];
  }

  return { list, canChangeFiles, exists, trashHandlers };
}
