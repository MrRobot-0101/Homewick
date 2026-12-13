/**
 * Notes on an occasion, each with who may read it (`OccasionNoteVisibility`).
 *
 * THE RULE for notes lives in `canSee()` here, and every route, search hit and activity line about a note
 * goes through it:
 *   - never a wall display;
 *   - never anyone the occasion is about (a birthday's notes are kept from the birthday person), unless
 *     the occasion is about the whole family (Christmas);
 *   - never anyone the note is about (`adults-except`);
 *   - `everyone` notes may be read by children too; the rest by grown-ups only.
 * A note the viewer may not see behaves exactly as if it did not exist.
 *
 * Grown-ups write notes. The occasion's old single "notes" field is the note in slot 'main'.
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ID, OccasionNote, OccasionNoteVisibility } from '@homewick/shared';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import type { OccasionCore, OccasionStore } from './occasions.js';
import { activity, occasionLink } from './platform.js';
import type { Actor } from '../../core/types.js';
import { jsonStrings, memberViewer, viewerOf, type Viewer } from './state.js';

export const NOTE_VISIBILITIES = ['everyone', 'adults', 'adults-except'] as const;

export interface NoteRow {
  id: string;
  occasion_id: string;
  text: string;
  visibility: string;
  about_ids: string;
  slot: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const visibilityOf = (r: NoteRow): OccasionNoteVisibility => ((NOTE_VISIBILITIES as readonly string[]).includes(r.visibility) ? (r.visibility as OccasionNoteVisibility) : 'adults');

const noteFields = {
  text: z.string().trim().min(1, 'write something').max(2000),
  visibility: z.enum(NOTE_VISIBILITIES),
  aboutIds: z.array(z.string().min(1)).max(40),
};
const noteCreate = z.object({ text: noteFields.text, visibility: noteFields.visibility.optional(), aboutIds: noteFields.aboutIds.optional() });
const notePatch = z.object(noteFields).partial();

export interface NoteStore {
  /** THE rule for notes. */
  canSee(row: NoteRow, occasion: OccasionCore, viewer: Viewer): boolean;
  /** The notes on an occasion the viewer may see, oldest first (the main note first). */
  visible(occasion: OccasionCore, viewer: Viewer): OccasionNote[];
  /** Every note row on an occasion — only for housekeeping, trash snapshots and the archive. */
  rowsFor(occasionId: ID): NoteRow[];
  /** Every note row — only for housekeeping and the archive. */
  allRows(): NoteRow[];
  /** The old single "notes" field: set the main note's text ('' removes it). Ignored for anyone who may not see it. */
  setMain(occasion: OccasionCore, text: string, viewer: Viewer): void;
  insertRow(row: NoteRow): void;
  removeForOccasion(occasionId: ID): number;
  removeRow(id: ID): number;
  /** The people a note is kept from, for activity lines and search hits (the occasion's people + the note's). */
  hiddenFrom(row: NoteRow, occasion: OccasionCore): ID[];
}

export function createNoteStore(app: FastifyInstance): NoteStore {
  const db = app.db;
  const q = {
    forOccasion: db.prepare("SELECT * FROM occasions_notes WHERE occasion_id = ? ORDER BY CASE WHEN slot = 'main' THEN 0 ELSE 1 END, created_at, rowid"),
    all: db.prepare('SELECT * FROM occasions_notes ORDER BY created_at, rowid'),
    insert: db.prepare(
      `INSERT INTO occasions_notes (id, occasion_id, text, visibility, about_ids, slot, created_by, created_at, updated_at)
       VALUES (@id, @occasion_id, @text, @visibility, @about_ids, @slot, @created_by, @created_at, @updated_at)`,
    ),
    update: db.prepare('UPDATE occasions_notes SET text = @text, visibility = @visibility, about_ids = @about_ids, updated_at = @updated_at WHERE id = @id'),
    remove: db.prepare('DELETE FROM occasions_notes WHERE id = ?'),
    removeForOccasion: db.prepare('DELETE FROM occasions_notes WHERE occasion_id = ?'),
  };

  const memberIds = (): Set<ID> => new Set(app.listMembers().map((m) => m.id));

  function canSee(row: NoteRow, occasion: OccasionCore, viewer: Viewer): boolean {
    if (viewer.isDisplay || !viewer.memberId) return false;
    if (!occasion.forEveryone && occasion.memberIds.includes(viewer.memberId)) return false;
    const vis = visibilityOf(row);
    if (vis === 'adults-except' && jsonStrings(row.about_ids).includes(viewer.memberId)) return false;
    return vis === 'everyone' || viewer.isAdult;
  }

  const toNote = (row: NoteRow, known: Set<ID>): OccasionNote => {
    const vis = visibilityOf(row);
    return {
      id: row.id,
      occasionId: row.occasion_id,
      text: row.text,
      visibility: vis,
      // Someone who has left is never named again (their id stays on the row for a privacy deletion).
      aboutIds: vis === 'adults-except' ? jsonStrings(row.about_ids).filter((id) => known.has(id)) : [],
      createdBy: row.created_by && known.has(row.created_by) ? row.created_by : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  const rowsFor = (occasionId: ID): NoteRow[] => q.forOccasion.all(occasionId) as NoteRow[];

  function visible(occasion: OccasionCore, viewer: Viewer): OccasionNote[] {
    if (viewer.isDisplay || !viewer.memberId) return [];
    const known = memberIds();
    return rowsFor(occasion.id)
      .filter((r) => canSee(r, occasion, viewer))
      .map((r) => toNote(r, known));
  }

  function hiddenFrom(row: NoteRow, occasion: OccasionCore): ID[] {
    const out = new Set<ID>(occasion.forEveryone ? [] : occasion.memberIds);
    if (visibilityOf(row) === 'adults-except') for (const id of jsonStrings(row.about_ids)) out.add(id);
    return [...out];
  }

  function setMain(occasion: OccasionCore, text: string, viewer: Viewer): void {
    const main = rowsFor(occasion.id).find((r) => r.slot === 'main');
    const clean = text.trim();
    if (main && !canSee(main, occasion, viewer)) {
      // The main note is kept from this person: what they wrote becomes a note of its own, never a change to that one.
      if (clean) insertRow(newRow(occasion.id, clean, 'adults', [], null, viewer.memberId));
      return;
    }
    if (!main) {
      if (clean) insertRow(newRow(occasion.id, clean, 'adults', [], 'main', viewer.memberId));
      return;
    }
    if (!clean) q.remove.run(main.id);
    else if (clean !== main.text) q.update.run({ id: main.id, text: clean, visibility: main.visibility, about_ids: main.about_ids, updated_at: nowIso() });
  }

  const insertRow = (row: NoteRow): void => void q.insert.run(row);

  return {
    canSee,
    visible,
    rowsFor,
    allRows: () => q.all.all() as NoteRow[],
    setMain,
    insertRow,
    removeForOccasion: (id) => q.removeForOccasion.run(id).changes,
    removeRow: (id) => q.remove.run(id).changes,
    hiddenFrom,
  };
}

function newRow(occasionId: ID, text: string, visibility: OccasionNoteVisibility, aboutIds: ID[], slot: string | null, by: ID | null): NoteRow {
  const now = nowIso();
  return { id: newId(), occasion_id: occasionId, text, visibility, about_ids: JSON.stringify(aboutIds), slot, created_by: by, created_at: now, updated_at: now };
}

/* ─────────────────────────────────── Routes ────────────────────────────────── */

export function registerNoteRoutes(app: FastifyInstance, notes: NoteStore, occasions: OccasionStore): void {
  const db = app.db;
  const getRow = db.prepare('SELECT * FROM occasions_notes WHERE id = ?');
  const update = db.prepare('UPDATE occasions_notes SET text = @text, visibility = @visibility, about_ids = @about_ids, updated_at = @updated_at WHERE id = @id');

  const changed = () => app.bus.publish('occasions');

  /** Who it is kept from: real members, never the writer themselves (they would lose sight of their own note). */
  function checkAbout(ids: ID[], viewer: Viewer): ID[] {
    const known = new Set(app.listMembers().map((m) => m.id));
    const out: ID[] = [];
    for (const id of new Set(ids)) {
      if (!known.has(id)) throw badRequest('aboutIds: that person is not in this household');
      if (id !== viewer.memberId) out.push(id);
    }
    return out;
  }

  function settle(visibility: OccasionNoteVisibility, about: ID[]): { visibility: OccasionNoteVisibility; about: ID[] } {
    if (visibility !== 'adults-except') return { visibility, about: [] };
    if (!about.length) throw badRequest('aboutIds: say who this note is about, so it can be kept from them');
    return { visibility, about };
  }

  /** The note, if the viewer may see it — otherwise the same 404 as for one that never existed. */
  function requireVisible(id: ID, viewer: Viewer): { row: NoteRow; occasion: OccasionCore } {
    const row = getRow.get(id) as NoteRow | undefined;
    const occasion = row ? occasions.get(row.occasion_id) : undefined;
    if (!row || !occasion || !notes.canSee(row, occasion, viewer)) throw notFound('No such note');
    return { row, occasion };
  }

  /** The occasion, when the viewer may write notes on it (not when it is about them). */
  function writable(id: ID, viewer: Viewer): OccasionCore {
    const occasion = occasions.require(id);
    if (!occasion.forEveryone && viewer.memberId && occasion.memberIds.includes(viewer.memberId)) {
      throw badRequest('This one is about you, so its notes are for everyone else');
    }
    return occasion;
  }

  /** One line in the activity log, never with the text (it may be the surprise itself), kept as tightly as every version of the note. */
  function record(viewer: Viewer, action: 'created' | 'updated' | 'deleted', rows: NoteRow[], occasion: OccasionCore, actor: Actor): void {
    const verb = action === 'created' ? 'added a note to' : action === 'deleted' ? 'removed a note from' : 'changed a note on';
    activity(app, {
      action,
      recordType: 'occasions.note',
      recordId: rows[0].id,
      summary: `${nameOf(app, viewer.memberId)} ${verb} ${occasion.title}`,
      url: occasionLink(occasion.id),
      actor,
      adultOnly: rows.some((r) => visibilityOf(r) !== 'everyone'),
      hiddenFrom: [...new Set(rows.flatMap((r) => notes.hiddenFrom(r, occasion)))],
    });
  }

  app.get('/api/occasions/:id/notes', async (req): Promise<OccasionNote[]> => {
    const viewer = viewerOf(req);
    const occasion = occasions.require((req.params as { id: string }).id);
    return notes.visible(occasion, viewer);
  });

  app.post('/api/occasions/:id/notes', { config: { adult: true } }, async (req): Promise<OccasionNote> => {
    const viewer = memberViewer(req);
    const occasion = writable((req.params as { id: string }).id, viewer);
    const input = parse(noteCreate, req.body);
    const { visibility, about } = settle(input.visibility ?? 'adults', checkAbout(input.aboutIds ?? [], viewer));
    const row = newRow(occasion.id, input.text, visibility, about, null, viewer.memberId);
    notes.insertRow(row);
    record(viewer, 'created', [row], occasion, req);
    changed();
    return notes.visible(occasion, viewer).find((n) => n.id === row.id)!;
  });

  app.patch('/api/occasions/notes/:noteId', { config: { adult: true } }, async (req): Promise<OccasionNote> => {
    const viewer = memberViewer(req);
    const { row, occasion } = requireVisible((req.params as { noteId: string }).noteId, viewer);
    const patch = parse(notePatch, req.body);
    const about = patch.aboutIds !== undefined ? checkAbout(patch.aboutIds, viewer) : jsonStrings(row.about_ids);
    const settled = settle(patch.visibility ?? visibilityOf(row), about);
    const next: NoteRow = { ...row, text: patch.text ?? row.text, visibility: settled.visibility, about_ids: JSON.stringify(settled.about), updated_at: nowIso() };
    update.run(next);
    // The line about it is kept as tightly as before AND after, so a note that was opened up says nothing to anyone new.
    record(viewer, 'updated', [row, next], occasion, req);
    changed();
    return notes.visible(occasion, viewer).find((n) => n.id === row.id)!;
  });

  app.delete('/api/occasions/notes/:noteId', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const viewer = memberViewer(req);
    const { row, occasion } = requireVisible((req.params as { noteId: string }).noteId, viewer);
    notes.removeRow(row.id);
    record(viewer, 'deleted', [row], occasion, req);
    changed();
    return { ok: true };
  });
}

/** A member's first name for activity lines ("Someone" when unknown or a wall display). */
export function nameOf(app: FastifyInstance, memberId: ID | null): string {
  if (!memberId) return 'Someone';
  return app.listMembers().find((m) => m.id === memberId)?.name ?? 'Someone';
}
