import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Attachment, ID, SearchHit, SessionRole, StorageUsage, Visibility } from '@homewick/shared';
import { handleSubject } from '../../core/notification-subjects.js';
import { whoDid } from '../../core/platform/names.js';
import type { Actor, HomewickModule } from '../../core/types.js';
import { HttpError, badRequest, forbidden, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import { ALLOWED_LABEL, convertToJpeg, inspectUpload, kindForMime, UnsupportedFileError, type FileKind } from './inspect.js';
import { withoutLocation } from './location.js';
import { prepareOriginal } from './originals.js';
import { contentDisposition, nameForMessage, sanitiseName, withExtension } from './names.js';
import { formatBytes, storageQuota, WARN_AT } from './quota.js';
import { AttachmentStorage, sweepOrphans } from './storage.js';

/**
 * Attachments: files hung on any record in any module. The contract (routes and the
 * `Attachment` shape) is at the top of packages/shared/src/attachments.ts.
 *
 * Rules enforced here, whatever the app shows:
 *  - wall displays get 403 on every route;
 *  - owner types starting "house.", "money.", "vehicles." or "renewals." are for
 *    adults and admins only (children get 403);
 *  - booking, vet and pet-insurance paperwork is adults-only file by file: children see
 *    only the files a grown-up has marked "Children can see this" (and get 403 for the rest);
 *  - every file URL checks the session, the area, the record's guards and the file's own rules;
 *  - pictures leave without their location (GPS) unless the uploader chose to keep it (location.ts);
 *  - a deleted file goes to Recently deleted and its bytes stay until it is purged;
 *  - the household storage limit, when an admin sets one, refuses uploads that would pass it (quota.ts);
 *  - only pictures, PDFs, plain text and office documents are kept, decided from the
 *    file's own bytes (inspect.ts), and only pictures and PDFs are ever shown in the
 *    browser — everything else is sent as a download;
 *  - names are labels only and never reach the filesystem (names.ts, storage.ts).
 */

/* ───────────────────────────── Rows & mapping ───────────────────────────── */

interface AttachmentRow {
  id: string;
  owner_type: string;
  owner_id: string;
  name: string;
  mime: string;
  size: number;
  label: string | null;
  has_thumb: number;
  uploaded_by: string | null;
  created_at: string;
  children_can_see: number;
  keep_location: number;
}

const toAttachment = (r: AttachmentRow): Attachment => ({
  id: r.id,
  ownerType: r.owner_type,
  ownerId: r.owner_id,
  name: r.name,
  mime: r.mime,
  size: r.size,
  label: r.label,
  uploadedBy: r.uploaded_by,
  createdAt: r.created_at,
  url: `/api/attachments/${r.id}/file`,
  thumbUrl: r.has_thumb === 1 ? `/api/attachments/${r.id}/thumb` : null,
  childrenCanSee: r.children_can_see === 1,
  keepLocation: r.keep_location === 1,
});

/* ───────────────────────────── Validation ───────────────────────────── */

/** Matches the multipart limit registered in app.ts. */
const MAX_FILE_MB = 40;
export const MAX_LABEL_LENGTH = 40;
const MAX_OWNER_ID_LENGTH = 100;
/** How much of a request's files are taken in before the record they belong to is known (small files after the fields still work). */
const BYTES_BEFORE_OWNER = 2 * 1024 * 1024;

/**
 * Whole areas that are for grown-ups, plus the kinds of paperwork that show prices in areas children
 * otherwise use: booking confirmations, vet invoices and insurance schedules.
 */
const GROWN_UP_AREAS = ['house.', 'money.', 'vehicles.', 'renewals.'];
/** Paperwork in areas children use: adults-only unless a grown-up shares one file with them. */
const PAPERWORK = ['trips.booking', 'pets.appointment', 'pets.insurance'];
/** Owner types whose files only adults and admins may see or change (by default, for the paperwork). */
export const isAdultOnly = (ownerType: string): boolean => [...GROWN_UP_AREAS, ...PAPERWORK].some((p) => ownerType.startsWith(p));
/** Whole areas that are for grown-ups: children never see their files, whatever. */
const isGrownUpArea = (ownerType: string): boolean => GROWN_UP_AREAS.some((p) => ownerType.startsWith(p));
/** Booking, vet and insurance paperwork: a grown-up may share a single safe file with the children. */
export const isPaperwork = (ownerType: string): boolean => PAPERWORK.some((p) => ownerType.startsWith(p));
/** Record type used for the activity log and Recently deleted. */
export const FILE_RECORD = 'attachments.file';

const ownerTypeSchema = z
  .string({ error: (iss) => (iss.input === undefined ? 'Say which kind of record the files belong to (ownerType)' : undefined) })
  .max(64)
  .regex(/^[a-z]+\.[a-z-]+$/, 'ownerType should look like "house.item"');
const ownerIdSchema = z
  .string({ error: (iss) => (iss.input === undefined ? 'Say which record the files belong to (ownerId)' : undefined) })
  .trim()
  .min(1, 'Say which record the files belong to (ownerId)')
  .max(MAX_OWNER_ID_LENGTH, 'That record id is too long')
  .regex(/^[^\u0000-\u001f\u007f]+$/, 'That record id has characters that are not allowed');
const labelSchema = z
  .string()
  .max(200)
  .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim())
  .refine((s) => Array.from(s).length <= MAX_LABEL_LENGTH, `Keep the label to ${MAX_LABEL_LENGTH} characters or fewer`);

const ownerSchema = z.object({ ownerType: ownerTypeSchema, ownerId: ownerIdSchema });
const uploadFieldsSchema = ownerSchema.extend({ label: labelSchema.optional() });
const patchSchema = z.object({
  name: z.string().max(400).optional(),
  label: labelSchema.nullable().optional(),
  childrenCanSee: z.boolean().optional(),
  keepLocation: z.boolean().optional(),
});
const quotaSchema = z.object({
  // Between 100 MB and 100 TB, or null for no limit.
  quotaBytes: z
    .number()
    .int()
    .min(100 * 1024 * 1024, 'Set the limit to at least 100 MB')
    .max(100 * 1024 ** 4)
    .nullable(),
});

/** What is kept in Recently deleted for one file: its row. */
interface FileSnapshot {
  row: AttachmentRow;
}

/** Never trusted for anything but the id lookup: an id is exactly what `newId()` makes. */
const ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

interface Received {
  id: string;
  /** The file name as the client sent it. */
  filename: string;
  declaredMime: string;
  /** Set when the file was refused before it was looked at (too big, empty). */
  refused: string | null;
}

interface Kept {
  id: string;
  name: string;
  kind: FileKind;
  size: number;
  hasThumb: boolean;
}

function nothingKeptMessage(skipped: { label: string; reason: string }[]): string {
  if (skipped.length === 1) return `${skipped[0].label} ${skipped[0].reason}.`;
  const shown = skipped.slice(0, 3).map((s) => `${s.label} ${s.reason}`);
  const more = skipped.length - shown.length;
  return `None of those ${skipped.length} files could be added: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}

/* ───────────────────────────── Module ───────────────────────────── */

type Viewer = { role: SessionRole; memberId: string | null };

const mod: HomewickModule = {
  name: 'attachments',
  migrations: [
    {
      id: 'attachments-001-init',
      sql: `
        CREATE TABLE attachments (
          id TEXT PRIMARY KEY,
          owner_type TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          name TEXT NOT NULL,
          mime TEXT NOT NULL,
          size INTEGER NOT NULL,
          label TEXT,
          has_thumb INTEGER NOT NULL DEFAULT 0,
          uploaded_by TEXT REFERENCES members(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX attachments_owner_idx ON attachments(owner_type, owner_id, created_at);
      `,
    },
    {
      // Additive only: two switches on each file (both off for every existing file), the household
      // storage limit, and the files waiting in Recently deleted (so a clean-up never takes them).
      id: 'attachments-002-sharing-location-storage',
      sql: `
        ALTER TABLE attachments ADD COLUMN children_can_see INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE attachments ADD COLUMN keep_location INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE attachments_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE attachments_held (
          id TEXT PRIMARY KEY,
          bytes INTEGER NOT NULL DEFAULT 0,
          held_at TEXT NOT NULL
        );
        CREATE INDEX attachments_uploader_idx ON attachments(uploaded_by);
      `,
    },
    {
      // When this home began writing activity lines that say by themselves who may see them. See lineStillOpen.
      id: 'attachments-003-lines-since',
      sql: `
        INSERT INTO attachments_settings (key, value, updated_at)
        VALUES ('lines_since', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      `,
    },
  ],

  register(app) {
    const db = app.db;
    const storage = new AttachmentStorage(app.config.dataDir);
    storage.clearTmpSync();
    const quota = storageQuota(app);

    /**
     * "Storage nearly full" ends once files or photos are deleted, or the limit is raised or removed, so that the house
     * is under the warning level again. No button: freeing room means choosing what to delete.
     */
    handleSubject(app, 'storage', {
      topics: ['attachments', 'albums'],
      state(_about, memberId) {
        if (app.listMembers().find((m) => m.id === memberId)?.role !== 'admin') return { open: false, how: 'gone' };
        const limit = quota.quotaBytes();
        if (limit === null) return { open: false, how: 'gone' };
        return quota.usedBytes() < limit * WARN_AT ? { open: false, how: 'done' } : { open: true };
      },
    });

    /* ─────────────── Who may see what ─────────────── */

    /** Wall displays never see attachments, whatever they belong to. */
    const refuseDisplay = (req: FastifyRequest): void => {
      if (req.auth!.role === 'display') throw forbidden('Files are not shown on the wall display');
    };
    const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth!.role, memberId: req.auth!.memberId });
    const grownUp = (role: SessionRole) => role === 'admin' || role === 'adult';

    /** Guards registered by other modules through `app.services.attachments.guard`. A guard that throws counts as "no". */
    type GuardCheck = (ownerType: string, ownerId: string, viewer: Viewer, access: 'read' | 'write') => boolean;
    const guards: { prefix: string; check: GuardCheck; childrenMayChange: boolean; checkEarlierLines: boolean; onlyFor?: (ownerType: string, ownerId: string) => ID[] | null; recordSeenBy?: (ownerType: string, ownerId: string, viewer: Viewer) => boolean }[] = [];
    /** A prefix ending in "." covers a whole area; any other names one kind of record exactly. */
    const guardsFor = (ownerType: string) => guards.filter((g) => (g.prefix.endsWith('.') ? ownerType.startsWith(g.prefix) : ownerType === g.prefix));
    const guardsAllow = (viewer: Viewer, ownerType: string, ownerId: string, access: 'read' | 'write' = 'read'): boolean => {
      for (const g of guardsFor(ownerType)) {
        try {
          if (!g.check(ownerType, ownerId, viewer, access)) return false;
        } catch (err) {
          app.log.error({ err, ownerType }, 'attachments: guard failed');
          return false;
        }
      }
      return true;
    };
    const allowedByGuards = (req: FastifyRequest, ownerType: string, ownerId: string, access: 'read' | 'write' = 'read'): boolean =>
      guardsAllow(viewerOf(req), ownerType, ownerId, access);

    /** A child sees paperwork only when a grown-up has shared that one file. */
    const childMaySee = (r: Pick<AttachmentRow, 'owner_type' | 'children_can_see'>) => !isPaperwork(r.owner_type) || r.children_can_see === 1;

    /** The same rules as the routes, for one viewer and one file (search, activity, recently deleted). */
    const canRead = (viewer: Viewer, r: Pick<AttachmentRow, 'owner_type' | 'owner_id' | 'children_can_see'>): boolean => {
      if (viewer.role === 'display') return false;
      if (!app.moduleEnabled(r.owner_type.split('.')[0] ?? '') || !guardsFor(r.owner_type).length) return false;
      if (!grownUp(viewer.role) && (isGrownUpArea(r.owner_type) || !childMaySee(r))) return false;
      return guardsAllow(viewer, r.owner_type, r.owner_id);
    };

    /** The only people a file's record belongs to, when it is private to some (null: it is not). */
    const onlyFor = (r: Pick<AttachmentRow, 'owner_type' | 'owner_id'>): ID[] | null => {
      for (const g of guardsFor(r.owner_type)) {
        const ids = g.onlyFor?.(r.owner_type, r.owner_id);
        if (ids) return ids;
      }
      return null;
    };

    /**
     * Who may see a line about this file outside its record (activity log, recently deleted, search):
     * grown-ups only for grown-up areas and unshared paperwork, and never anyone the record is kept from.
     * A private record's line names its own people, so that someone who joins the household later is left out too.
     * Where the files are for fewer people than the record (`recordSeenBy`), search and Recently deleted ask the
     * guard again each time they are read; stored activity lines use `lineVisibility`.
     */
    const visibilityOf = (r: Pick<AttachmentRow, 'owner_type' | 'owner_id' | 'children_can_see'>): Visibility => {
      const own = guardsFor(r.owner_type);
      const sees = (viewer: Viewer): boolean => own.every((g) => (g.recordSeenBy ?? g.check)(r.owner_type, r.owner_id, viewer, 'read'));
      const hiddenFrom = own.length
        ? app
            .listMembers()
            .filter((m) => !sees({ role: m.role, memberId: m.id }))
            .map((m) => m.id)
        : [];
      const only = onlyFor(r);
      return { adultOnly: isGrownUpArea(r.owner_type) || (isPaperwork(r.owner_type) && r.children_can_see !== 1), hiddenFrom, ...(only ? { memberIds: only } : {}) };
    };

    /**
     * The visibility stored with an activity line, which has to hold once the file has gone. Where the files are for
     * fewer people than the record: grown-ups only, unless a child may see them; then the line names who may.
     */
    const lineVisibility = (r: AttachmentRow): Visibility => {
      const v = visibilityOf(r);
      if (!guardsFor(r.owner_type).some((g) => g.recordSeenBy)) return v;
      const allowed = app.listMembers().filter((m) => guardsAllow({ role: m.role, memberId: m.id }, r.owner_type, r.owner_id));
      if (!allowed.some((m) => m.role === 'child')) return { ...v, adultOnly: true };
      return { ...v, memberIds: allowed.map((m) => m.id) };
    };

    /** …and the grown-up parts of the house are closed to children. */
    const checkAccess = (req: FastifyRequest, ownerType: string, ownerId?: string): void => {
      refuseDisplay(req);
      // Files of an area the household has switched off go with it.
      if (!app.moduleEnabled(ownerType.split('.')[0] ?? '')) throw notFound('This part of Homewick is switched off');
      // Files hang off records of an area that has registered itself here; nothing else is a place to keep them.
      if (!guardsFor(ownerType).length) throw notFound('No such file');
      if (isGrownUpArea(ownerType) && !grownUp(req.auth!.role)) throw forbidden('Only a grown-up can see these files');
      // Record-level rules (a present's receipt must not reach its recipient) belong to the module that owns the record.
      if (ownerId !== undefined && !allowedByGuards(req, ownerType, ownerId)) throw notFound('No such file');
    };
    /**
     * Adding, renaming and removing files. Whoever may not see them gets the same answer as for reading;
     * beyond that, grown-ups may change the files of anything they can see, and a child only where the
     * module that owns the record has said so (`childrenMayChange`) and its guard agrees for this record.
     */
    const checkWrite = (req: FastifyRequest, ownerType: string, ownerId: string): void => {
      checkAccess(req, ownerType, ownerId);
      const role = req.auth!.role;
      if (grownUp(role)) {
        if (!allowedByGuards(req, ownerType, ownerId, 'write')) throw forbidden('You can look at these files but not change them');
        return;
      }
      if (isPaperwork(ownerType)) throw forbidden('Only a grown-up can change these files');
      const own = guardsFor(ownerType).filter((g) => g.childrenMayChange);
      if (!own.length || !allowedByGuards(req, ownerType, ownerId, 'write')) throw forbidden('Ask a grown-up to change these files');
    };

    const rowById = (id: string): AttachmentRow | undefined =>
      ID_SHAPE.test(id) ? (db.prepare('SELECT * FROM attachments WHERE id = ?').get(id) as AttachmentRow | undefined) : undefined;
    /** The attachment, once the caller has been cleared to see it. */
    const mustRow = (req: FastifyRequest, id: string): AttachmentRow => {
      refuseDisplay(req);
      const row = rowById(id);
      if (!row) throw notFound('No such file');
      checkAccess(req, row.owner_type, row.owner_id);
      if (!grownUp(req.auth!.role) && !childMaySee(row)) throw forbidden('Only a grown-up can see these files');
      return row;
    };
    const rowsFor = (ownerType: string, ownerId: string): AttachmentRow[] =>
      db.prepare('SELECT * FROM attachments WHERE owner_type = ? AND owner_id = ? ORDER BY created_at, rowid').all(ownerType, ownerId) as AttachmentRow[];

    /* ─────────────── Activity log ─────────────── */

    /**
     * Who may see a file can depend on whose record it is on, so a child's activity log asks again about each line:
     * where its record's guard says so (`checkEarlierLines`), the child has to be able to see the file now. Once a
     * file has gone for good, a line keeps to what was stored with it; lines from before `lines_since` are left out.
     */
    const linesSince = (db.prepare("SELECT value FROM attachments_settings WHERE key = 'lines_since'").get() as { value: string } | undefined)?.value ?? '';
    const lineStillOpen = (viewer: Viewer, id: string | null, at: string): boolean => {
      if (viewer.role !== 'child') return true;
      if (!id) return false;
      let row = rowById(id);
      if (!row) {
        const kept = db.prepare('SELECT snapshot FROM platform_trash WHERE record_type = ? AND record_id = ?').get(FILE_RECORD, id) as { snapshot: string } | undefined;
        row = kept ? (JSON.parse(kept.snapshot) as FileSnapshot).row : undefined;
      }
      if (!row) return at >= linesSince;
      return !guardsFor(row.owner_type).some((g) => g.checkEarlierLines) || guardsAllow(viewer, row.owner_type, row.owner_id);
    };
    app.services.activity?.screen?.(FILE_RECORD, lineStillOpen);

    const record = (
      actor: Actor,
      action: string,
      r: AttachmentRow,
      summary: string,
      changes?: { field: string; from: string | null; to: string | null }[],
    ) =>
      app.services.activity?.record({
        module: 'attachments',
        action,
        recordType: FILE_RECORD,
        recordId: r.id,
        summary,
        changes,
        url: action === 'deleted' ? null : `/files/${r.id}`,
        actor,
        ...lineVisibility(r),
      });

    /* ─────────────── List & counts ─────────────── */

    app.get<{ Querystring: { ownerType?: string; ownerId?: string } }>('/api/attachments', async (req): Promise<Attachment[]> => {
      refuseDisplay(req);
      const owner = parse(ownerSchema, { ownerType: req.query.ownerType, ownerId: req.query.ownerId });
      checkAccess(req, owner.ownerType, owner.ownerId);
      const adult = grownUp(req.auth!.role);
      return rowsFor(owner.ownerType, owner.ownerId)
        .filter((r) => adult || childMaySee(r))
        .map(toAttachment);
    });

    // Not in the shared contract: lets a whole list of records show its paperclip counts with one request.
    app.get<{ Querystring: { ownerType?: string } }>('/api/attachments/counts', async (req): Promise<Record<string, number>> => {
      refuseDisplay(req);
      const ownerType = parse(ownerTypeSchema, req.query.ownerType);
      checkAccess(req, ownerType);
      const sharedOnly = !grownUp(req.auth!.role) && isPaperwork(ownerType);
      const rows = db
        .prepare(`SELECT owner_id, COUNT(*) AS n FROM attachments WHERE owner_type = ?${sharedOnly ? ' AND children_can_see = 1' : ''} GROUP BY owner_id`)
        .all(ownerType) as { owner_id: string; n: number }[];
      return Object.fromEntries(rows.filter((r) => allowedByGuards(req, ownerType, r.owner_id)).map((r) => [r.owner_id, r.n]));
    });

    /* ─────────────── Upload ─────────────── */

    app.post('/api/attachments', async (req, reply): Promise<Attachment[]> => {
      refuseDisplay(req);
      if (!req.isMultipart()) throw badRequest('Send the files as multipart/form-data: ownerType, ownerId, then one or more "file" parts');
      await storage.ensureDirs();

      const fields: Record<string, string> = {};
      const received: Received[] = [];
      /** Ids whose final files exist (or may exist) but have no row yet. */
      const written: string[] = [];
      let finished = false;
      const arriving = quota.arriving();
      const cleanUp = async () => {
        await Promise.all([...received.map((r) => storage.removeTmp(r.id)), ...written.map((id) => storage.remove(id))]);
      };

      try {
        // Oversized files are skipped (and reported) instead of failing the whole batch.
        // (`throwFileSizeLimit` is honoured per call by @fastify/multipart but missing from its typings.)
        const partsOptions = { throwFileSizeLimit: false } as Parameters<typeof req.parts>[0];
        let ownerChecked = false;
        let beforeOwner = 0;
        for await (const part of req.parts(partsOptions)) {
          if (part.type !== 'file') {
            // A value cut at the size limit is turned away, never saved short.
            if (part.valueTruncated) throw httpError(413, 'too_large', 'The details sent with those files are too long');
            if (typeof part.value === 'string' && (part.fieldname === 'ownerType' || part.fieldname === 'ownerId' || part.fieldname === 'label')) {
              fields[part.fieldname] = part.value;
            }
            continue;
          }
          if (part.fieldname !== 'file') {
            part.file.resume(); // not ours: let it drain
            continue;
          }
          // When the owner came first (as our own app sends it), refuse before taking in megabytes.
          if (!ownerChecked && fields.ownerType !== undefined && fields.ownerId !== undefined) {
            const early = parse(ownerSchema, fields);
            checkWrite(req, early.ownerType, early.ownerId);
            ownerChecked = true;
          }
          // A household that is already at its storage limit is told so before the upload is taken in.
          if (received.length === 0) quota.check(1);
          const id = newId();
          const entry: Received = { id, filename: part.filename ?? '', declaredMime: part.mimetype ?? '', refused: null };
          received.push(entry);
          // Straight to disk: a 40 MB file never sits in memory. Until the owner has been named and checked (a client that
          // sends it after the files), only a small amount is taken in, so a request that will be refused costs little.
          await pipeline(
            part.file,
            async function* (source: AsyncIterable<Buffer>) {
              for await (const chunk of source) {
                if (!ownerChecked) {
                  beforeOwner += chunk.length;
                  if (beforeOwner > BYTES_BEFORE_OWNER) throw badRequest('Send ownerType and ownerId before the files');
                }
                arriving.take(chunk.length);
                yield chunk;
              }
            },
            fs.createWriteStream(storage.tmp(id), { flags: 'wx' }),
          );
          const size = (await fsp.stat(storage.tmp(id))).size;
          if (size === 0 && !part.filename) {
            // An empty file input in a browser form — not an upload at all.
            await storage.removeTmp(id);
            received.pop();
          } else if (part.file.truncated) {
            entry.refused = `is larger than ${MAX_FILE_MB} MB`;
          } else if (size === 0) {
            entry.refused = 'is empty';
          }
          if (entry.refused) {
            await storage.removeTmp(id);
            arriving.drop(size);
          }
        }

        const owner = parse(uploadFieldsSchema, fields);
        checkWrite(req, owner.ownerType, owner.ownerId);
        if (received.length === 0) throw badRequest(`No files were sent — Homewick keeps ${ALLOWED_LABEL}`);

        const kept: Kept[] = [];
        const skipped: { label: string; reason: string }[] = [];
        for (const item of received) {
          const label = nameForMessage(item.filename);
          if (item.refused) {
            skipped.push({ label, reason: item.refused });
            continue;
          }
          const tmp = storage.tmp(item.id);
          written.push(item.id);
          try {
            const found = await inspectUpload(tmp, sanitiseName(item.filename), item.declaredMime, storage.thumb(item.id));
            let size: number;
            if (found.needsJpeg) {
              size = await convertToJpeg(tmp, storage.file(item.id));
            } else {
              await fsp.rename(tmp, storage.file(item.id));
              size = (await fsp.stat(storage.file(item.id))).size;
            }
            // A converted photo is no longer what its old extension said, so that goes too.
            const given = sanitiseName(item.filename);
            const base = found.needsJpeg ? given.replace(/\.(heic|heif)$/i, '') : given;
            kept.push({ id: item.id, name: withExtension(base, found.kind.exts), kind: found.kind, size, hasThumb: found.hasThumb });
          } catch (err) {
            await storage.remove(item.id);
            if (!(err instanceof UnsupportedFileError)) throw err;
            skipped.push({ label, reason: err.reason });
          }
        }
        if (kept.length === 0) throw badRequest(nothingKeptMessage(skipped));
        // Converting pictures takes a while: who is asking, and whether the record is still theirs to change, are looked up again.
        app.homewickAuth.checkStillAllowed(req);
        checkWrite(req, owner.ownerType, owner.ownerId);

        const createdAt = nowIso();
        const insert = db.prepare(
          `INSERT INTO attachments (id, owner_type, owner_id, name, mime, size, label, has_thumb, uploaded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        db.transaction(() => {
          // Checked again with the real sizes, in the same step as saving: two uploads at once can't both squeeze in.
          quota.check(kept.reduce((n, k) => n + k.size, 0));
          for (const k of kept) {
            insert.run(k.id, owner.ownerType, owner.ownerId, k.name, k.kind.mime, k.size, owner.label || null, k.hasThumb ? 1 : 0, req.auth!.memberId, createdAt);
          }
        })();
        finished = true;

        app.bus.publish('attachments');
        if (skipped.length) reply.header('x-homewick-skipped', String(skipped.length));
        const byId = new Map(rowsFor(owner.ownerType, owner.ownerId).map((r) => [r.id, r]));
        const saved = kept.map((k) => byId.get(k.id)!); // in upload order
        const who = whoDid(app, req);
        record(
          req,
          'created',
          saved[0],
          saved.length === 1 ? `${who} added the file “${saved[0].name}”` : `${who} added ${saved.length} files, starting with “${saved[0].name}”`,
        );
        quota.afterUpload();
        return saved.map(toAttachment);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'FST_FILES_LIMIT') throw httpError(413, 'too_many_files', 'That is too many files for one go — add up to 50 at a time');
        // The client went away mid-upload: not a server fault, so don't log it as one.
        if (code === 'ERR_STREAM_PREMATURE_CLOSE' || req.raw.aborted) throw httpError(400, 'upload_interrupted', 'The upload was interrupted — please try again');
        throw err;
      } finally {
        arriving.end();
        // Temp files always go; finished files only stay when their rows were saved.
        if (finished) await Promise.all(received.map((r) => storage.removeTmp(r.id)));
        else await cleanUp();
      }
    });

    /* ─────────────── One file: details, rename, relabel, share, delete ─────────────── */

    app.get<{ Params: { id: string } }>('/api/attachments/:id', async (req): Promise<Attachment> => toAttachment(mustRow(req, req.params.id)));

    app.patch<{ Params: { id: string } }>('/api/attachments/:id', async (req): Promise<Attachment> => {
      const row = mustRow(req, req.params.id);
      checkWrite(req, row.owner_type, row.owner_id);
      const body = parse(patchSchema, req.body ?? {});
      const sets: string[] = [];
      const values: unknown[] = [];
      let newName: string | null = null;
      if (body.name !== undefined) {
        const clean = sanitiseName(body.name);
        if (!clean) throw badRequest('Give the file a name');
        // Whatever it is called, it keeps an extension that matches what it is.
        newName = withExtension(clean, kindForMime(row.mime)?.exts ?? ['bin']);
        sets.push('name = ?');
        values.push(newName);
      }
      if (body.label !== undefined) {
        sets.push('label = ?');
        values.push(body.label || null);
      }
      const sharing = body.childrenCanSee !== undefined && body.childrenCanSee !== (row.children_can_see === 1);
      if (body.childrenCanSee !== undefined) {
        if (!isPaperwork(row.owner_type)) throw badRequest('Only booking, vet and insurance paperwork can be shared with children');
        if (!grownUp(req.auth!.role)) throw forbidden('Only a grown-up can choose who sees this file');
        sets.push('children_can_see = ?');
        values.push(body.childrenCanSee ? 1 : 0);
      }
      if (body.keepLocation !== undefined) {
        if (!row.mime.startsWith('image/')) throw badRequest('Only pictures have a location to keep');
        const mine = row.uploaded_by !== null ? row.uploaded_by === req.auth!.memberId : req.auth!.role === 'admin';
        if (!mine) throw forbidden('Only the person who added this picture can choose to keep its location');
        sets.push('keep_location = ?');
        values.push(body.keepLocation ? 1 : 0);
      }
      if (sets.length) {
        const res = db.prepare(`UPDATE attachments SET ${sets.join(', ')} WHERE id = ?`).run(...values, row.id);
        if (res.changes === 0) throw notFound('No such file');
        app.bus.publish('attachments');
      }
      const updated = rowById(row.id);
      if (!updated) throw notFound('No such file');
      const who = whoDid(app, req);
      // Taken back from the children: so are the lines already written about it.
      if (sharing && !body.childrenCanSee) app.services.activity?.restrict?.({ module: 'attachments', recordIds: [row.id] }, { adultOnly: true });
      if (sharing) {
        // Logged for grown-ups, as the paperwork itself is: who opened which file to the children, and when.
        app.services.activity?.record({
          module: 'attachments',
          action: 'shared',
          recordType: FILE_RECORD,
          recordId: row.id,
          summary: body.childrenCanSee ? `${who} let the children see “${updated.name}”` : `${who} made “${updated.name}” grown-ups only again`,
          changes: [{ field: 'Children can see it', from: row.children_can_see ? 'Yes' : 'No', to: body.childrenCanSee ? 'Yes' : 'No' }],
          url: `/files/${row.id}`,
          actor: req,
          ...visibilityOf(row),
          adultOnly: true,
        });
      }
      if (newName !== null && newName !== row.name) record(req, 'updated', updated, `${who} renamed a file to “${newName}”`, [{ field: 'Name', from: row.name, to: newName }]);
      return toAttachment(updated);
    });

    /** Files of a record that is in Recently deleted stay on disk until it is purged; this says which. */
    const hold = db.prepare('INSERT INTO attachments_held (id, bytes, held_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET bytes = excluded.bytes, held_at = excluded.held_at');
    const release = db.prepare('DELETE FROM attachments_held WHERE id = ?');

    app.delete<{ Params: { id: string } }>('/api/attachments/:id', async (req) => {
      const row = mustRow(req, req.params.id);
      checkWrite(req, row.owner_type, row.owner_id);
      const trash = app.services.trash;
      db.transaction(() => {
        db.prepare('DELETE FROM attachments WHERE id = ?').run(row.id);
        if (trash) hold.run(row.id, row.size, nowIso());
      })();
      if (trash) {
        const v = visibilityOf(row);
        trash.put({
          recordType: FILE_RECORD,
          recordId: row.id,
          title: row.name,
          snapshot: { row } satisfies FileSnapshot,
          actor: req,
          // Children may put back what they were allowed to take away (their own bucket-list photo, say).
          childrenMayRestore: !isAdultOnly(row.owner_type) && guardsFor(row.owner_type).some((g) => g.childrenMayChange),
          ...v,
        });
      } else {
        await storage.remove(row.id);
      }
      record(req, 'deleted', row, `${whoDid(app, req)} deleted the file “${row.name}”`);
      app.bus.publish('attachments');
      return { ok: true as const };
    });

    app.services.trash?.handler(FILE_RECORD, {
      module: 'attachments',
      // Its record may have become more private since (an expense marked private): its guard is asked again. A record
      // that has gone too lets nobody through, and then what was saved with the file decides.
      membersNow(snapshot) {
        const { row } = (snapshot ?? {}) as Partial<FileSnapshot>;
        if (!row) return null;
        const only = onlyFor(row);
        if (only) return only;
        const members = app.listMembers();
        const now = members.filter((m) => guardsAllow({ role: m.role, memberId: m.id }, row.owner_type, row.owner_id)).map((m) => m.id);
        // Nobody at all: the record has gone or is in Recently deleted itself. The grown-ups are left, as saved.
        if (!now.length) return members.filter((m) => grownUp(m.role)).map((m) => m.id);
        return now.length < members.length ? now : null;
      },
      restore(snapshot, by) {
        const { row } = snapshot as FileSnapshot;
        if (!row || typeof row.id !== 'string' || !ID_SHAPE.test(row.id)) throw badRequest('That file can’t be put back');
        // A child puts back only a file on a record whose files they may change.
        if (!grownUp(by.role) && (isAdultOnly(row.owner_type) || !guardsFor(row.owner_type).some((g) => g.childrenMayChange) || !guardsAllow(by, row.owner_type, row.owner_id, 'write'))) {
          throw forbidden('Ask a grown-up to change these files');
        }
        // Where files waiting here are not counted (no server limit), putting one back needs room like a new one.
        if (quota.operatorBytes() === null) quota.check(row.size);
        const uploader = row.uploaded_by && db.prepare('SELECT 1 FROM members WHERE id = ?').get(row.uploaded_by) ? row.uploaded_by : null;
        db.prepare(
          `INSERT INTO attachments (id, owner_type, owner_id, name, mime, size, label, has_thumb, uploaded_by, created_at, children_can_see, keep_location)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          row.id,
          row.owner_type,
          row.owner_id,
          row.name,
          row.mime,
          row.size,
          row.label,
          row.has_thumb,
          uploader,
          row.created_at,
          row.children_can_see ?? 0,
          row.keep_location ?? 0,
        );
        release.run(row.id);
        app.bus.publish('attachments');
      },
      async purge(snapshot) {
        const { row } = (snapshot ?? {}) as Partial<FileSnapshot>;
        if (!row || typeof row.id !== 'string' || !ID_SHAPE.test(row.id)) return;
        release.run(row.id);
        // Never the bytes of a file that is back (or was never really gone).
        if (rowById(row.id)) return;
        await storage.remove(row.id);
      },
    });

    /* ─────────────── The files themselves ─────────────── */

    const sizeOf = async (file: string): Promise<number> => {
      try {
        const stat = await fsp.stat(file);
        if (!stat.isFile()) throw new Error('not a file');
        return stat.size;
      } catch {
        throw notFound('That file is missing');
      }
    };

    app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/api/attachments/:id/file', async (req, reply) => {
      const row = mustRow(req, req.params.id);
      const file = storage.file(row.id);
      const size = await sizeOf(file);
      const kind = kindForMime(row.mime);
      const download = req.query.download !== undefined && req.query.download !== '0';
      // Only pictures and PDFs open in the browser. Anything we do not recognise goes out as opaque bytes.
      const disposition = !download && kind?.inline ? 'inline' : 'attachment';
      let type = !kind ? 'application/octet-stream' : kind.mime.startsWith('text/') ? `${kind.mime}; charset=utf-8` : kind.mime;
      // Pictures leave without their location unless whoever added them chose to keep it.
      const strip = Boolean(kind?.image) && row.keep_location !== 1;

      // The bytes never change, but the name in the header can, and so can who is asking and the location choice:
      // let the browser keep its copy, and make it check with us before using it.
      const etag = `"${row.id}-${disposition[0]}${strip ? 'c' : 'k'}-${createHash('sha1').update(row.name).digest('hex').slice(0, 10)}"`;
      reply.header('Cache-Control', 'private, no-cache');
      reply.header('ETag', etag);
      reply.header('X-Content-Type-Options', 'nosniff');
      if (req.headers['if-none-match'] === etag) return reply.status(304).send();

      let body: Buffer | fs.ReadStream;
      let length = size;
      if (strip) {
        try {
          const clean = await prepareOriginal(app, req, reply, async () => withoutLocation(await fsp.readFile(file)));
          body = clean.data;
          length = clean.data.length;
          if (clean.mime) type = clean.mime;
        } catch (err) {
          if (err instanceof HttpError) throw err; // the queue's own answer: busy, try again
          app.log.error({ err, id: row.id }, 'attachments: could not take the location out of a picture');
          throw httpError(500, 'location', 'This picture could not be made safe to share. Try again later.');
        }
      } else {
        body = fs.createReadStream(file);
      }
      reply.header('Content-Disposition', contentDisposition(disposition, row.name));
      // Nothing we serve needs to run anything. (Not on PDFs: browsers' built-in viewers refuse to open under a sandbox.)
      if (kind?.mime !== 'application/pdf') reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
      reply.header('Content-Length', length);
      reply.type(type);
      return reply.send(body);
    });

    app.get<{ Params: { id: string } }>('/api/attachments/:id/thumb', async (req, reply) => {
      const row = mustRow(req, req.params.id);
      if (row.has_thumb !== 1) throw notFound('That file has no preview');
      const file = storage.thumb(row.id);
      const size = await sizeOf(file);

      // A thumbnail is written once and never changes (and, made by sharp, carries no metadata), but who is asking
      // can: the browser keeps its copy and checks with us before using it.
      const etag = `"${row.id}-thumb"`;
      reply.header('Cache-Control', 'private, no-cache');
      reply.header('ETag', etag);
      reply.header('X-Content-Type-Options', 'nosniff');
      if (req.headers['if-none-match'] === etag) return reply.status(304).send();

      reply.header('Content-Disposition', contentDisposition('inline', `${row.name.replace(/\.[A-Za-z0-9]{1,10}$/, '')}-preview.jpg`));
      reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
      reply.header('Content-Length', size);
      reply.type('image/jpeg');
      return reply.send(fs.createReadStream(file));
    });

    /* ─────────────── Household storage (admins) ─────────────── */

    app.get('/api/storage', { config: { admin: true } }, async (): Promise<StorageUsage> => quota.usage());

    app.put('/api/storage/quota', { config: { admin: true } }, async (req): Promise<StorageUsage> => {
      const body = parse(quotaSchema, req.body ?? {});
      const before = quota.storedQuotaBytes();
      // A limit set by whoever runs this server stays: a household can ask for less, never more, and cannot remove it.
      const operator = quota.operatorBytes();
      if (operator !== null && (body.quotaBytes === null || body.quotaBytes > operator)) {
        throw badRequest(`This Homewick has a storage limit of ${formatBytes(operator)}. You can set a lower limit, but not a higher one or none.`);
      }
      quota.setQuota(body.quotaBytes);
      if (before !== body.quotaBytes) {
        app.services.activity?.record({
          module: 'attachments',
          action: 'updated',
          recordType: 'attachments.quota',
          recordId: null,
          summary: body.quotaBytes === null ? `${whoDid(app, req)} removed the storage limit` : `${whoDid(app, req)} set the storage limit to ${formatBytes(body.quotaBytes)}`,
          changes: [{ field: 'Storage limit', from: before === null ? 'None' : formatBytes(before), to: body.quotaBytes === null ? 'None' : formatBytes(body.quotaBytes) }],
          url: '/settings/storage',
          actor: req,
          adminOnly: true,
        });
      }
      app.bus.publish('attachments');
      return quota.usage();
    });

    /* ─────────────── Search ─────────────── */

    app.services.search?.provider('attachments', (q, viewer) => {
      if (viewer.role === 'display') return [];
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const found = db
        .prepare(`SELECT * FROM attachments WHERE name LIKE ? ESCAPE '\\' OR label LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 200`)
        .all(like, like) as AttachmentRow[];
      const hits: SearchHit[] = [];
      for (const r of found) {
        if (!canRead(viewer, r)) continue;
        hits.push({
          module: 'attachments',
          type: 'file',
          id: r.id,
          title: r.name,
          subtitle: r.label ? `File · ${r.label}` : 'File',
          url: `/files/${r.id}`,
          date: r.created_at.slice(0, 10),
          ...visibilityOf(r),
        });
        if (hits.length >= 40) break;
      }
      return hits;
    });

    /* ─────────────── Tidying up ─────────────── */

    // Files left behind with no row (a crash mid-upload, a restore of the database without the folder…),
    // never the files of anything waiting in Recently deleted, and never anything less than a day old.
    app.scheduler.every('attachments-orphans', 6 * 60 * 60_000, async () => {
      const inUse = db.prepare('SELECT 1 FROM attachments WHERE id = ? UNION ALL SELECT 1 FROM attachments_held WHERE id = ?');
      const removed = await sweepOrphans(storage, (id) => inUse.get(id, id) !== undefined);
      if (removed) app.log.info({ removed }, 'attachments: removed files that belonged to nothing');
    });

    /* ─────────────── For other modules ─────────────── */

    app.services.attachments = {
      guard(prefix, check, opts) {
        guards.push({
          prefix,
          check,
          childrenMayChange: opts?.childrenMayChange === true,
          checkEarlierLines: opts?.checkEarlierLines === true,
          onlyFor: opts?.onlyFor,
          recordSeenBy: opts?.recordSeenBy,
        });
      },
      removeFor(ownerType, ownerId) {
        const ids = (db.prepare('SELECT id FROM attachments WHERE owner_type = ? AND owner_id = ?').all(ownerType, ownerId) as { id: string }[]).map((r) => r.id);
        if (!ids.length) return 0;
        db.prepare('DELETE FROM attachments WHERE owner_type = ? AND owner_id = ?').run(ownerType, ownerId);
        for (const id of ids) storage.removeSync(id);
        app.bus.publish('attachments');
        return ids.length;
      },
      count(ownerType, ownerId) {
        return (db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE owner_type = ? AND owner_id = ?').get(ownerType, ownerId) as { n: number }).n;
      },
    };
  },
};

export default mod;
