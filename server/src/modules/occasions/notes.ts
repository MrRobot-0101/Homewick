/**
 * Notes on an occasion, each with who may read it (`OccasionNoteVisibility`).
 *
 * THE RULE for notes lives in `canSee()` here, and every route, search hit and activity line about a note
 * goes through it:
 *   - never a wall display;
 *   - your own notes are never hidden from you (but see `authorOf` for one somebody else rewrites);
 *   - never anyone the occasion is about (a birthday's notes are kept from the birthday person), unless
 *     the occasion is about the whole family (Christmas);
 *   - never anyone the note is about (`adults-except`);
 *   - never anyone taken off the occasion, for a note written or changed while they were on it;
 *   - `everyone` notes may be read by children too; the rest by grown-ups only.
 * A note the viewer may not see behaves exactly as if it did not exist.
 *
 * Grown-ups write notes. The occasion's old single "notes" field is the note in slot 'main', or, for someone
 * that note is kept from, their own note in slot 'main:<their id>', which reads to them as the main one.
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
  /** Members the occasion was about when they were taken off it: this note stays kept from them. */
  kept_from: string;
  /** Members the occasion was about when this was written or changed; null (or absent) when that is not known. */
  people_then?: string | null;
}

const ownSlot = (memberId: ID): string => `main:${memberId}`;

/** Whether `memberId` may have been on the occasion while this was written (yes, when that is not known). */
export const writtenWhileOn = (row: { people_then?: string | null }, memberId: ID): boolean => row.people_then == null || jsonStrings(row.people_then).includes(memberId);

/** Who was on the occasion while something was written: as before, plus these. Not known stays not known. */
export const peopleThen = (before: string | null | undefined, now: ID[]): string | null => (before == null ? null : JSON.stringify([...new Set([...jsonStrings(before), ...now])]));

/** The people an occasion is kept from for now: those it is about, unless it is about everyone. */
const peopleOn = (occasion: OccasionCore): ID[] => (occasion.forEveryone ? [] : occasion.memberIds);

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
  /**
   * The old single "notes" field: set the main note's text ('' removes it). Ignored for anyone who may not see it.
   * `alsoOn`: people the same save puts on the occasion, who count as on it while this is written.
   */
  setMain(occasion: OccasionCore, text: string, viewer: Viewer, alsoOn?: ID[]): void;
  /** `row` with new words or visibility, as `by` leaves it on this occasion. */
  revised(row: NoteRow, patch: Pick<NoteRow, 'text' | 'visibility' | 'about_ids'>, occasion: OccasionCore, by: ID | null, alsoOn?: ID[]): NoteRow;
  save(row: NoteRow): void;
  insertRow(row: NoteRow): void;
  removeForOccasion(occasionId: ID): number;
  removeRow(id: ID): number;
  /** People are about to be put on an occasion: record on notes that do not say yet that these were on it until now. */
  noteWhoWasOn(occasionId: ID, on: ID[]): void;
  /** Keep from these members what was written on an occasion while they were on it, whoever it is about from now on. */
  keepFrom(occasionId: ID, ids: ID[]): void;
  /** The people a note is kept from, for activity lines and search hits (the occasion's people + the note's). */
  hiddenFrom(row: NoteRow, occasion: OccasionCore): ID[];
}

export function createNoteStore(app: FastifyInstance): NoteStore {
  const db = app.db;
  const q = {
    forOccasion: db.prepare("SELECT * FROM occasions_notes WHERE occasion_id = ? ORDER BY CASE WHEN slot = 'main' THEN 0 ELSE 1 END, created_at, rowid"),
    all: db.prepare('SELECT * FROM occasions_notes ORDER BY created_at, rowid'),
    insert: db.prepare(
      `INSERT INTO occasions_notes (id, occasion_id, text, visibility, about_ids, slot, created_by, created_at, updated_at, kept_from, people_then)
       VALUES (@id, @occasion_id, @text, @visibility, @about_ids, @slot, @created_by, @created_at, @updated_at, @kept_from, @people_then)`,
    ),
    setKeptFrom: db.prepare('UPDATE occasions_notes SET kept_from = ? WHERE id = ?'),
    update: db.prepare(
      'UPDATE occasions_notes SET text = @text, visibility = @visibility, about_ids = @about_ids, created_by = @created_by, people_then = @people_then, updated_at = @updated_at WHERE id = @id',
    ),
    fillPeopleThen: db.prepare('UPDATE occasions_notes SET people_then = ? WHERE occasion_id = ? AND people_then IS NULL'),
    remove: db.prepare('DELETE FROM occasions_notes WHERE id = ?'),
    removeForOccasion: db.prepare('DELETE FROM occasions_notes WHERE occasion_id = ?'),
  };

  const memberIds = (): Set<ID> => new Set(app.listMembers().map((m) => m.id));

  function canSee(row: NoteRow, occasion: OccasionCore, viewer: Viewer): boolean {
    if (viewer.isDisplay || !viewer.memberId) return false;
    const vis = visibilityOf(row);
    if (row.created_by !== viewer.memberId) {
      if (peopleOn(occasion).includes(viewer.memberId)) return false;
      if (jsonStrings(row.kept_from).includes(viewer.memberId)) return false;
      if (vis === 'adults-except' && jsonStrings(row.about_ids).includes(viewer.memberId)) return false;
    }
    return vis === 'everyone' || viewer.isAdult;
  }

  /**
   * Whose note it is once `by` has changed its words. Somebody else rewriting a note while its writer is on the
   * occasion, or among the people it is about, makes it their own note: the writer does not read what was put in it.
   */
  function authorOf(row: NoteRow, patch: Pick<NoteRow, 'text' | 'visibility' | 'about_ids'>, occasion: OccasionCore, by: ID | null): ID | null {
    const author = row.created_by;
    if (!author || !by || author === by || patch.text === row.text) return author;
    const keptFromAuthor = peopleOn(occasion).includes(author) || (patch.visibility === 'adults-except' && jsonStrings(patch.about_ids).includes(author));
    return keptFromAuthor ? by : author;
  }

  function revised(row: NoteRow, patch: Pick<NoteRow, 'text' | 'visibility' | 'about_ids'>, occasion: OccasionCore, by: ID | null, alsoOn: ID[] = []): NoteRow {
    return {
      ...row,
      ...patch,
      created_by: authorOf(row, patch, occasion, by),
      people_then: peopleThen(row.people_then, [...peopleOn(occasion), ...alsoOn]),
      updated_at: nowIso(),
    };
  }

  const save = (row: NoteRow): void =>
    void q.update.run({ id: row.id, text: row.text, visibility: row.visibility, about_ids: row.about_ids, created_by: row.created_by, people_then: row.people_then ?? null, updated_at: row.updated_at });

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
    const rows = rowsFor(occasion.id).filter((r) => canSee(r, occasion, viewer));
    // Their own stand-in for the main note comes first, as the main note does (which the rows already put first).
    const own = rows.findIndex((r) => r.slot === ownSlot(viewer.memberId!));
    if (own > 0 && rows[0]!.slot !== 'main') rows.unshift(...rows.splice(own, 1));
    return rows.map((r) => toNote(r, known));
  }

  function hiddenFrom(row: NoteRow, occasion: OccasionCore): ID[] {
    const out = new Set<ID>(occasion.forEveryone ? [] : occasion.memberIds);
    if (visibilityOf(row) === 'adults-except') for (const id of jsonStrings(row.about_ids)) out.add(id);
    for (const id of jsonStrings(row.kept_from)) out.add(id);
    if (row.created_by) out.delete(row.created_by);
    return [...out];
  }

  function setMain(occasion: OccasionCore, text: string, viewer: Viewer, alsoOn: ID[] = []): void {
    const rows = rowsFor(occasion.id);
    const shared = rows.find((r) => r.slot === 'main');
    const clean = text.trim();
    const on = [...new Set([...peopleOn(occasion), ...alsoOn])];
    // A main note kept from this person is never changed by them: theirs is a note of its own, which they go on editing.
    const hidden = shared !== undefined && !canSee(shared, occasion, viewer);
    const own = viewer.memberId ? rows.find((r) => r.slot === ownSlot(viewer.memberId!) && canSee(r, occasion, viewer)) : undefined;
    const main = shared && !hidden ? shared : own;
    if (!main) {
      if (clean) insertRow(newRow(occasion.id, clean, 'adults', [], hidden && viewer.memberId ? ownSlot(viewer.memberId) : 'main', viewer.memberId, on));
      return;
    }
    if (!clean) q.remove.run(main.id);
    else if (clean !== main.text) save(revised(main, { text: clean, visibility: main.visibility, about_ids: main.about_ids }, occasion, viewer.memberId, alsoOn));
  }

  // A note kept in Recently deleted before `kept_from` or `people_then` existed has none.
  const insertRow = (row: NoteRow): void => void q.insert.run({ ...row, kept_from: row.kept_from ?? '[]', people_then: row.people_then ?? null });

  function keepFrom(occasionId: ID, ids: ID[]): void {
    if (!ids.length) return;
    for (const row of rowsFor(occasionId)) {
      const add = ids.filter((id) => id !== row.created_by && writtenWhileOn(row, id));
      if (add.length) q.setKeptFrom.run(JSON.stringify([...new Set([...jsonStrings(row.kept_from), ...add])]), row.id);
    }
  }

  return {
    canSee,
    visible,
    rowsFor,
    allRows: () => q.all.all() as NoteRow[],
    setMain,
    revised,
    save,
    insertRow,
    removeForOccasion: (id) => q.removeForOccasion.run(id).changes,
    removeRow: (id) => q.remove.run(id).changes,
    noteWhoWasOn: (occasionId, on) => void q.fillPeopleThen.run(JSON.stringify(on), occasionId),
    keepFrom,
    hiddenFrom,
  };
}

function newRow(occasionId: ID, text: string, visibility: OccasionNoteVisibility, aboutIds: ID[], slot: string | null, by: ID | null, on: ID[]): NoteRow {
  const now = nowIso();
  return { id: newId(), occasion_id: occasionId, text, visibility, about_ids: JSON.stringify(aboutIds), slot, created_by: by, created_at: now, updated_at: now, kept_from: '[]', people_then: JSON.stringify(on) };
}

/* ─────────────────────────────────── Routes ────────────────────────────────── */

export function registerNoteRoutes(app: FastifyInstance, notes: NoteStore, occasions: OccasionStore): void {
  const db = app.db;
  const getRow = db.prepare('SELECT * FROM occasions_notes WHERE id = ?');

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
    const row = newRow(occasion.id, input.text, visibility, about, null, viewer.memberId, peopleOn(occasion));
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
    const next = notes.revised(row, { text: patch.text ?? row.text, visibility: settled.visibility, about_ids: JSON.stringify(settled.about) }, occasion, viewer.memberId);
    notes.save(next);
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
