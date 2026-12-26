import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Album, AlbumWithPhotos, Photo, SearchHit, SessionRole, Visibility } from '@homewick/shared';
import { whoDid } from '../../core/platform/names.js';
import type { Actor, HomewickModule } from '../../core/types.js';
import { HttpError, ID_FORM, addDays, badRequest, forbidden, httpError, isIsoDate, localDate, newId, notFound, nowIso, parse, zonedToUtc } from '../../core/util.js';
import { withoutLocation } from '../attachments/location.js';
import { createFairQueue, prepareOriginal } from '../attachments/originals.js';
import { storageQuota } from '../attachments/quota.js';
import { importImage, MEDIUM_MAX, mediumCopy, SUPPORTED_FORMATS_LABEL, UnsupportedImageError, type ImportedImage } from './imaging.js';
import { dayDistance, MEMORY_LIMIT, memoryWindows, pickSlideshow, seededDraw, SLIDESHOW_BLOCK_MS } from './selection.js';
import { isVariant, PhotoStorage, RENDITION_EXT, RENDITION_MIME, sweepPhotoOrphans, VARIANTS, type StoredPhoto } from './storage.js';

/**
 * Photos: family albums. Rules enforced here, whatever the app shows:
 *  - albums are the whole family's, except a private album, which only the grown-up who made it can see
 *    (every route, the slideshow, memories, search and every /media URL answer as if it did not exist);
 *  - a photo is moved into a private album only by whoever added it, or whoever made the album it is in;
 *  - an original leaves without its location (GPS) unless its private album's owner chose to keep it;
 *    thumbnails and display copies never carry metadata (sharp writes none);
 *  - a deleted photo or album goes to Recently deleted with its files, which stay until it is purged;
 *  - uploads count towards the household storage limit (../attachments/quota.ts).
 */

/* ───────────────────────────── Rows & mapping ───────────────────────────── */

interface AlbumRow {
  id: string;
  title: string;
  description: string;
  date: string | null;
  event_id: string | null;
  cover_photo_id: string | null;
  created_by: string | null;
  created_at: string;
  private: number;
  /** The member a private album belongs to; null once they have left (it then passes to the admins). */
  private_to: string | null;
  keep_location: number;
  photo_count: number;
  /** The explicit cover if it is (still) in the album, else the album's first photo. */
  cover_id: string | null;
  date_auto_at: string | null;
}

interface PhotoRow {
  id: string;
  album_id: string;
  caption: string;
  width: number;
  height: number;
  taken_at: string | null;
  favorite: number;
  uploaded_by: string | null;
  created_at: string;
  original_ext: string;
  original_mime: string;
  /** Bytes on disk: the original and both renditions. Null only until the start-up backfill has run. */
  bytes: number | null;
}

/** The albums table's own columns (what Recently deleted keeps). */
type AlbumColumns = Omit<AlbumRow, 'photo_count' | 'cover_id'>;
interface AlbumSnapshot {
  album: AlbumColumns;
  photos: PhotoRow[];
}
interface PhotoSnapshot {
  photo: PhotoRow;
  albumTitle: string;
}
export const ALBUM_RECORD = 'photos.album';
export const PHOTO_RECORD = 'photos.photo';

type Viewer = { role: SessionRole; memberId: string | null };
const grownUp = (role: SessionRole) => role === 'admin' || role === 'adult';

/** May this viewer see the album (and so its photos and their files)? */
export function canSeeAlbum(viewer: Viewer, a: Pick<AlbumRow, 'private' | 'private_to'>): boolean {
  if (a.private !== 1) return true;
  if (!grownUp(viewer.role)) return false;
  if (a.private_to) return viewer.memberId === a.private_to;
  return viewer.role === 'admin';
}
/**
 * Whose album it is, for hiding what is in it: the grown-up who made it, or whose private album it is now (an admin,
 * once they have left).
 */
export function isAlbumOwner(viewer: Viewer, a: Pick<AlbumRow, 'private' | 'private_to' | 'created_by'>): boolean {
  const owner = a.private === 1 ? a.private_to : a.created_by;
  return grownUp(viewer.role) && (owner ? owner === viewer.memberId : viewer.role === 'admin');
}
/**
 * Deleting is for grown-ups, and for whoever uploaded the photo: a child can tidy up their own pictures but
 * not delete a parent's, or a whole family album. A child may delete an album only if they made it and every
 * photo in it is theirs.
 */
export function canDeletePhoto(viewer: Viewer, p: Pick<PhotoRow, 'uploaded_by'>): boolean {
  return grownUp(viewer.role) || (!!viewer.memberId && p.uploaded_by === viewer.memberId);
}
export function canDeleteAlbum(viewer: Viewer, a: Pick<AlbumRow, 'created_by'>, photos: Pick<PhotoRow, 'uploaded_by'>[]): boolean {
  if (grownUp(viewer.role)) return true;
  return !!viewer.memberId && a.created_by === viewer.memberId && photos.every((p) => p.uploaded_by === viewer.memberId);
}

/** The same as a Visibility, for the activity log, recently deleted and search. */
const albumVisibility = (a: Pick<AlbumRow, 'private' | 'private_to'>): Visibility =>
  a.private !== 1 ? {} : a.private_to ? { adultOnly: true, memberIds: [a.private_to] } : { adminOnly: true };

/** Order of photos inside an album: capture time, then (for photos without one) upload order. */
const PHOTO_ORDER = 'p.taken_at IS NULL, p.taken_at, p.created_at, p.rowid';

const ALBUM_SELECT = `
  SELECT a.*,
    (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id) AS photo_count,
    COALESCE(
      (SELECT p.id FROM photos p WHERE p.id = a.cover_photo_id AND p.album_id = a.id),
      (SELECT p.id FROM photos p WHERE p.album_id = a.id ORDER BY ${PHOTO_ORDER} LIMIT 1)
    ) AS cover_id
  FROM albums a`;

const mediaUrl = (photoId: string, variant: 'thumb' | 'medium' | 'display' | 'original') => `/media/photos/${photoId}/${variant}`;

const toAlbum = (r: AlbumRow): Album => ({
  id: r.id,
  title: r.title,
  description: r.description,
  date: r.date,
  eventId: r.event_id,
  coverPhotoId: r.cover_photo_id,
  coverUrl: r.cover_id ? mediaUrl(r.cover_id, 'thumb') : null,
  photoCount: r.photo_count,
  createdBy: r.created_by,
  createdAt: r.created_at,
  private: r.private === 1,
  keepLocation: r.private === 1 && r.private_to !== null && r.keep_location === 1,
  ...(r.private === 1 && r.private_to === null ? { ownerless: true } : {}),
});

const toPhoto = (r: PhotoRow): Photo => ({
  id: r.id,
  albumId: r.album_id,
  caption: r.caption,
  width: r.width,
  height: r.height,
  takenAt: r.taken_at,
  favorite: r.favorite === 1,
  uploadedBy: r.uploaded_by,
  createdAt: r.created_at,
  thumbUrl: mediaUrl(r.id, 'thumb'),
  mediumUrl: mediaUrl(r.id, 'medium'),
  displayUrl: mediaUrl(r.id, 'display'),
  originalUrl: mediaUrl(r.id, 'original'),
});

const stored = (r: PhotoRow): StoredPhoto => ({ id: r.id, albumId: r.album_id, originalExt: r.original_ext });

/* ───────────────────────────── Validation ───────────────────────────── */

const isRealDate = (s: string): boolean => {
  if (!isIsoDate(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

const albumFields = {
  title: z.string().trim().min(1, 'Give the album a title').max(120),
  private: z.boolean(),
  keepLocation: z.boolean(),
  description: z.string().trim().max(2000),
  date: z.string().refine(isRealDate, 'Expected a date like 2024-08-17').nullable(),
  eventId: z.string().trim().max(64).regex(ID_FORM, 'That is not an event id').nullable(),
  coverPhotoId: z.string().trim().min(1).max(64).nullable(),
};
const albumCreateSchema = z.object({
  title: albumFields.title,
  description: albumFields.description.optional(),
  date: albumFields.date.optional(),
  eventId: albumFields.eventId.optional(),
  coverPhotoId: albumFields.coverPhotoId.optional(),
  private: albumFields.private.optional(),
  keepLocation: albumFields.keepLocation.optional(),
});
const albumPatchSchema = z.object(albumFields).partial();

const photoPatchSchema = z.object({
  caption: z.string().trim().max(500).optional(),
  favorite: z.boolean().optional(),
  albumId: z.string().trim().min(1).max(64).optional(),
});

/* ───────────────────────────── Upload helpers ───────────────────────────── */

/** Photos converted at once. Each runs two sharp pipelines, which matches libuv's default pool of four threads. */
const PROCESS_CONCURRENCY = 2;
/** Received-but-unprocessed uploads allowed on disk before we stop reading the request (back-pressure). */
const MAX_BACKLOG = 6;
/** Matches the multipart limit registered in app.ts. */
const MAX_FILE_MB = 40;
/** An album dated by its photos takes an earlier date from photos that arrive within this long of the last ones. */
const DATING_WINDOW_MS = 60 * 60_000;
/** Medium copies one person, and everyone together, may have waiting. Past that the display copy is sent as it is. */
export const MEDIUM_WAITING_EACH = 20;
export const MEDIUM_WAITING_ALL = 60;
const SLIDESHOW_DEFAULT = 40;
const SLIDESHOW_MAX = 200;

type Outcome =
  | { kind: 'imported'; photoId: string; image: ImportedImage; bytes: number }
  | { kind: 'skipped'; label: string; reason: string }
  | { kind: 'failed'; error: unknown };

/** Run at most `max` tasks at a time. */
function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    // Hand our slot straight to the next in line, if anyone is waiting.
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/** A client filename made safe to quote back in an error message. It is never used on disk. */
function fileLabel(filename: string | undefined): string {
  const base = (filename ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f"]/g, '')
    .trim();
  if (!base) return 'That file';
  return `"${base.length > 60 ? `${base.slice(0, 57)}…` : base}"`;
}

function nothingImportedMessage(skipped: { label: string; reason: string }[]): string {
  if (skipped.length === 1) return `${skipped[0].label} ${skipped[0].reason}.`;
  const shown = skipped.slice(0, 3).map((s) => `${s.label} ${s.reason}`);
  const more = skipped.length - shown.length;
  return `None of those ${skipped.length} files could be added: ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}

/* ───────────────────────────── Module ───────────────────────────── */

const mod: HomewickModule = {
  name: 'photos',
  migrations: [
    {
      id: 'photos-001-init',
      sql: `
        CREATE TABLE albums (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          date TEXT,
          event_id TEXT,
          cover_photo_id TEXT,
          created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE photos (
          id TEXT PRIMARY KEY,
          album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
          caption TEXT NOT NULL DEFAULT '',
          width INTEGER NOT NULL,
          height INTEGER NOT NULL,
          taken_at TEXT,
          favorite INTEGER NOT NULL DEFAULT 0,
          uploaded_by TEXT REFERENCES members(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          original_ext TEXT NOT NULL,
          original_mime TEXT NOT NULL
        );
        CREATE INDEX photos_album_idx ON photos(album_id, taken_at);
        CREATE INDEX photos_taken_idx ON photos(taken_at);
        CREATE INDEX photos_favorite_idx ON photos(favorite);
      `,
    },
    {
      // Additive only: every existing album stays the family's, with locations removed; sizes are
      // filled in from disk at start-up; Recently deleted keeps its files listed in photos_held.
      id: 'photos-002-private-location-storage',
      sql: `
        ALTER TABLE albums ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE albums ADD COLUMN private_to TEXT;
        ALTER TABLE albums ADD COLUMN keep_location INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE photos ADD COLUMN bytes INTEGER;
        CREATE TABLE photos_held (
          kind TEXT NOT NULL,
          id TEXT NOT NULL,
          album_id TEXT NOT NULL,
          bytes INTEGER NOT NULL DEFAULT 0,
          held_at TEXT NOT NULL,
          PRIMARY KEY (kind, id)
        );
        CREATE INDEX photos_uploader_idx ON photos(uploaded_by);
      `,
    },
    {
      // Whether the album was private, and whose, for a photo waiting in Recently deleted whose album has been
      // deleted too. Photos already waiting take it from their album's own entry there.
      id: 'photos-003-held-privacy',
      sql: `
        ALTER TABLE photos_held ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE photos_held ADD COLUMN private_to TEXT;
        UPDATE photos_held SET
          private = COALESCE((SELECT json_extract(t.snapshot, '$.album.private') FROM platform_trash t
                               WHERE t.record_type = 'photos.album' AND t.record_id = photos_held.album_id), 0),
          private_to = (SELECT json_extract(t.snapshot, '$.album.private_to') FROM platform_trash t
                         WHERE t.record_type = 'photos.album' AND t.record_id = photos_held.album_id)
        WHERE kind = 'photo' AND album_id NOT IN (SELECT id FROM albums);
      `,
    },
    {
      // When the album's date was last taken from its photos; empty once a person has set the date.
      id: 'photos-004-dated-from-photos',
      sql: 'ALTER TABLE albums ADD COLUMN date_auto_at TEXT;',
    },
  ],

  register(app) {
    const db = app.db;
    const storage = new PhotoStorage(app.config.dataDir);
    storage.clearTmpSync();
    const limit = createLimiter(PROCESS_CONCURRENCY);
    /** Medium copies are made one at a time, so a screen filling up never crowds out everything else; people take turns. */
    const mediumQueue = createFairQueue({ atOnce: 1, waitingEach: MEDIUM_WAITING_EACH, waitingAll: MEDIUM_WAITING_ALL });
    const timezone = () => app.settings.get().timezone;
    const quota = storageQuota(app);
    /** Visitors may be near a wall display: it is not sent what the family wrote about an album. */
    const forWall = (req: FastifyRequest, album: Album): Album => (req.auth?.role === 'display' ? { ...album, description: '' } : album);
    const viewerOf = (req: FastifyRequest): Viewer => ({ role: req.auth!.role, memberId: req.auth!.memberId });

    const albumRow = (id: string): AlbumRow | undefined => db.prepare(`${ALBUM_SELECT} WHERE a.id = ?`).get(id) as AlbumRow | undefined;
    /** The album, when this viewer may see it; 404 otherwise (a private album never admits that it exists). */
    const mustAlbum = (req: FastifyRequest, id: string): AlbumRow => {
      const row = albumRow(id);
      if (!row || !canSeeAlbum(viewerOf(req), row)) throw notFound('No such album');
      return row;
    };
    const photoRow = (id: string): PhotoRow | undefined => db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as PhotoRow | undefined;
    /** The photo and its album, when this viewer may see them. */
    const mustPhoto = (req: FastifyRequest, id: string): { photo: PhotoRow; album: AlbumRow } => {
      const photo = photoRow(id);
      const album = photo ? albumRow(photo.album_id) : undefined;
      if (!photo || !album || !canSeeAlbum(viewerOf(req), album)) throw notFound('No such photo');
      return { photo, album };
    };
    const albumPhotos = (albumId: string): PhotoRow[] =>
      db.prepare(`SELECT p.* FROM photos p WHERE p.album_id = ? ORDER BY ${PHOTO_ORDER}`).all(albumId) as PhotoRow[];
    const memberExists = (id: string | null) => Boolean(id && db.prepare('SELECT 1 FROM members WHERE id = ?').get(id));

    /** What a photo takes on disk. Missing files count as nothing. */
    const bytesOnDisk = (p: StoredPhoto): number =>
      VARIANTS.reduce((n, v) => {
        try {
          return n + fs.statSync(storage.file(p, v)).size;
        } catch {
          return n;
        }
      }, 0);
    // Photos added before sizes were recorded: fill them in once, from disk.
    {
      const missing = db.prepare('SELECT * FROM photos WHERE bytes IS NULL').all() as PhotoRow[];
      if (missing.length) {
        const set = db.prepare('UPDATE photos SET bytes = ? WHERE id = ?');
        db.transaction(() => {
          for (const p of missing) set.run(bytesOnDisk(stored(p)), p.id);
        })();
      }
    }

    /* ─────────────── Activity log ─────────────── */

    const record = (actor: Actor, action: string, recordType: string, recordId: string, album: AlbumColumns, summary: string, url: string | null) =>
      app.services.activity?.record({ module: 'photos', action, recordType, recordId, summary, url, actor, ...albumVisibility(album) });

    /* ─────────────── Albums ─────────────── */

    app.get('/api/albums', async (req): Promise<Album[]> => {
      const tz = timezone();
      const viewer = viewerOf(req);
      const rows = (db.prepare(ALBUM_SELECT).all() as AlbumRow[]).filter((r) => canSeeAlbum(viewer, r));
      // Newest first by the album's date; undated albums slot in by the day they were created.
      const key = (r: AlbumRow) => r.date ?? localDate(tz, new Date(r.created_at));
      return rows
        .map((r) => ({ r, k: key(r) }))
        .sort((a, b) => (a.k < b.k ? 1 : a.k > b.k ? -1 : a.r.created_at < b.r.created_at ? 1 : a.r.created_at > b.r.created_at ? -1 : 0))
        .map((x) => forWall(req, toAlbum(x.r)));
    });

    app.post('/api/albums', async (req): Promise<Album> => {
      const body = parse(albumCreateSchema, req.body ?? {});
      if (body.coverPhotoId) throw badRequest('A new album has no photos yet — choose a cover after uploading');
      const makePrivate = body.private === true;
      if (makePrivate && !grownUp(req.auth!.role)) throw forbidden('Only a grown-up can make a private album');
      if (body.keepLocation && !makePrivate) throw badRequest('Only a private album can keep where its photos were taken');
      const id = newId();
      db.prepare(
        `INSERT INTO albums (id, title, description, date, event_id, cover_photo_id, created_by, created_at, private, private_to, keep_location)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        body.title,
        body.description ?? '',
        body.date ?? null,
        body.eventId ?? null,
        req.auth!.memberId,
        nowIso(),
        makePrivate ? 1 : 0,
        makePrivate ? req.auth!.memberId : null,
        makePrivate && body.keepLocation ? 1 : 0,
      );
      app.bus.publish('albums');
      const created = albumRow(id)!;
      record(req, 'created', ALBUM_RECORD, id, created, `${whoDid(app, req)} made a new ${makePrivate ? 'private ' : ''}album, “${created.title}”`, `/photos/${id}`);
      return toAlbum(created);
    });

    app.get<{ Params: { id: string } }>('/api/albums/:id', async (req): Promise<AlbumWithPhotos> => {
      const album = mustAlbum(req, req.params.id);
      return { ...forWall(req, toAlbum(album)), photos: albumPhotos(album.id).map(toPhoto) };
    });

    app.patch<{ Params: { id: string } }>('/api/albums/:id', async (req): Promise<Album> => {
      const album = mustAlbum(req, req.params.id);
      const body = parse(albumPatchSchema, req.body ?? {});
      if (body.coverPhotoId) {
        const cover = photoRow(body.coverPhotoId);
        if (!cover || cover.album_id !== album.id) throw badRequest('The cover must be a photo in this album');
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      const set = (column: string, value: unknown) => {
        sets.push(`${column} = ?`);
        values.push(value);
      };
      if (body.title !== undefined) set('title', body.title);
      if (body.description !== undefined) set('description', body.description);
      if (body.date !== undefined) set('date', body.date);
      // A date a person chose stays theirs: later uploads do not move it.
      if (body.date !== undefined && body.date !== album.date) set('date_auto_at', null);
      if (body.eventId !== undefined) set('event_id', body.eventId);
      if (body.coverPhotoId !== undefined) set('cover_photo_id', body.coverPhotoId);

      // Privacy is the owner's choice alone: the grown-up who made the album (an admin, once they have left).
      const me = req.auth!.memberId;
      const isOwner = isAlbumOwner(viewerOf(req), album);
      const willBePrivate = body.private ?? album.private === 1;
      if (body.private !== undefined && body.private !== (album.private === 1)) {
        if (!isOwner) throw forbidden(body.private ? 'Only the grown-up who made this album can make it private' : 'Only the owner of this album can share it with the family');
        set('private', body.private ? 1 : 0);
        set('private_to', body.private ? me : null);
        if (!body.private) set('keep_location', 0);
      }
      if (body.keepLocation !== undefined) {
        if (body.keepLocation && !willBePrivate) throw badRequest('Only a private album can keep where its photos were taken');
        // The owner has left: nobody would get the location back, so the switch is not stored as on.
        if (body.keepLocation && album.private === 1 && album.private_to === null && body.private !== false) {
          throw badRequest('This album has no owner now, so it cannot keep where its photos were taken');
        }
        if (body.keepLocation !== (album.keep_location === 1) && !isOwner) throw forbidden('Only the owner of this album can change that');
        if (willBePrivate || !body.keepLocation) set('keep_location', body.keepLocation ? 1 : 0);
      }
      if (sets.length) {
        db.prepare(`UPDATE albums SET ${sets.join(', ')} WHERE id = ?`).run(...values, album.id);
        app.bus.publish('albums');
      }
      const after = albumRow(album.id)!;
      const who = whoDid(app, req);
      if (after.private === 1 && album.private !== 1) {
        // Made private: the lines already written about the album and its photos follow.
        const photos = db.prepare("SELECT id FROM photos WHERE album_id = ? UNION SELECT id FROM photos_held WHERE kind = 'photo' AND album_id = ?").all(album.id, album.id) as { id: string }[];
        app.services.activity?.restrict?.({ module: 'photos', recordIds: [album.id, ...photos.map((p) => p.id)], url: `/photos/${album.id}` }, albumVisibility(after));
      }
      if (after.private !== album.private) {
        const others = after.private === 1 && db.prepare('SELECT 1 FROM photos WHERE album_id = ? AND uploaded_by IS NOT ? LIMIT 1').get(album.id, me);
        if (others) {
          // It holds other people's photos, so the line is for those who could see it before. It gives the name they
          // knew and is tied to neither the album nor a photo, so it is not narrowed with them later.
          app.services.activity?.record({ module: 'photos', action: 'updated', recordType: ALBUM_RECORD, recordId: null, summary: `${who} made the album “${album.title}” private`, url: null, actor: req, ...albumVisibility(album) });
        } else {
          // The line is for whoever can see the album afterwards: just its owner, or the whole family.
          record(req, 'updated', ALBUM_RECORD, album.id, after, after.private ? `${who} made the album “${after.title}” private` : `${who} shared the album “${after.title}” with the family`, `/photos/${album.id}`);
        }
      } else if (after.title !== album.title) {
        record(req, 'updated', ALBUM_RECORD, album.id, after, `${who} renamed an album to “${after.title}”`, `/photos/${album.id}`);
      }
      return toAlbum(after);
    });

    /* Recently deleted keeps the files of what it holds (photos_held); the clean-up never takes them. */
    const hold = db.prepare(
      'INSERT INTO photos_held (kind, id, album_id, bytes, held_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET album_id = excluded.album_id, bytes = excluded.bytes, held_at = excluded.held_at',
    );
    const release = db.prepare('DELETE FROM photos_held WHERE kind = ? AND id = ?');
    const albumColumns = (r: AlbumRow): AlbumColumns => {
      const { photo_count: _n, cover_id: _c, ...cols } = r;
      return cols;
    };

    app.delete<{ Params: { id: string } }>('/api/albums/:id', async (req) => {
      const album = mustAlbum(req, req.params.id);
      const photos = albumPhotos(album.id);
      if (!canDeleteAlbum(viewerOf(req), album, photos)) throw forbidden('Only a grown-up can delete this album — it has photos other people added');
      const trash = app.services.trash;
      db.transaction(() => {
        db.prepare('DELETE FROM albums WHERE id = ?').run(album.id); // photos cascade
        if (trash) hold.run('album', album.id, album.id, photos.reduce((n, p) => n + (p.bytes ?? 0), 0), nowIso());
        // Photos deleted from it earlier stay as private as the album was.
        db.prepare("UPDATE photos_held SET private = ?, private_to = ? WHERE kind = 'photo' AND album_id = ?").run(album.private, album.private_to, album.id);
      })();
      if (trash) {
        trash.put({
          recordType: ALBUM_RECORD,
          recordId: album.id,
          title: album.title,
          snapshot: { album: albumColumns(album), photos } satisfies AlbumSnapshot,
          actor: req,
          childrenMayRestore: album.private !== 1 && app.listMembers().some((m) => m.role === 'child' && canDeleteAlbum({ role: m.role, memberId: m.id }, album, photos)),
          ...albumVisibility(album),
        });
      } else {
        await storage.removeAlbum(album.id);
      }
      record(req, 'deleted', ALBUM_RECORD, album.id, album, `${whoDid(app, req)} deleted the album “${album.title}”${photos.length ? ` (${photos.length} photo${photos.length === 1 ? '' : 's'})` : ''}`, null);
      app.bus.publish('albums');
      return { ok: true };
    });

    /* ─────────────── Upload ─────────────── */

    app.post<{ Params: { id: string } }>('/api/albums/:id/photos', async (req, reply): Promise<Photo[]> => {
      const album = mustAlbum(req, req.params.id);
      if (!req.isMultipart()) throw badRequest('Send the photos as multipart/form-data in the field "photos"');
      const tz = timezone();
      await storage.ensureTmpDir();
      await storage.ensureAlbumDir(album.id);

      const tasks: Promise<Outcome>[] = [];
      const backlog = new Set<Promise<Outcome>>();
      /** Every id we may have written files for, so a failed request leaves nothing behind. */
      const touched: StoredPhoto[] = [];
      const tmpIds: string[] = [];
      let sawFile = false;
      const arriving = quota.arriving();

      /** Convert one received upload. Never rejects — problems come back as an Outcome. */
      const processUpload = async (photoId: string, label: string, size: number): Promise<Outcome> => {
        const tmp = storage.tmpFile(photoId);
        const target: StoredPhoto = { id: photoId, albumId: album.id, originalExt: RENDITION_EXT };
        touched.push(target);
        try {
          const image = await importImage(tmp, { thumb: storage.file(target, 'thumb'), display: storage.file(target, 'display') }, tz);
          target.originalExt = image.originalExt;
          await fsp.rename(tmp, storage.file(target, 'original'));
          return { kind: 'imported', photoId, image, bytes: bytesOnDisk(target) };
        } catch (err) {
          await storage.removePhoto(target);
          await storage.removeTmp(photoId);
          arriving.drop(size);
          if (err instanceof UnsupportedImageError) return { kind: 'skipped', label, reason: err.reason };
          return { kind: 'failed', error: err };
        }
      };

      const cleanUp = async () => {
        await Promise.allSettled(tasks);
        await Promise.all([...touched.map((p) => storage.removePhoto(p)), ...tmpIds.map((id) => storage.removeTmp(id))]);
        if (!albumRow(album.id)) await storage.pruneAlbumDir(album.id);
      };

      let outcomes: Outcome[];
      /** The album as it is once everything has arrived. */
      let albumNow: AlbumRow;
      try {
        // Oversized files are skipped (and reported) instead of failing the whole batch.
        // (`throwFileSizeLimit` is honoured per call by @fastify/multipart but missing from its typings.)
        const partsOptions = { throwFileSizeLimit: false } as Parameters<typeof req.parts>[0];
        for await (const part of req.parts(partsOptions)) {
          if (part.type !== 'file') continue;
          // A household already at its storage limit is told so before any photo is taken in.
          if (tmpIds.length === 0) quota.check(1);
          const photoId = newId();
          const label = fileLabel(part.filename);
          const tmp = storage.tmpFile(photoId);
          tmpIds.push(photoId);
          // Straight to disk: a 40 MB original never sits in memory.
          await pipeline(
            part.file,
            async function* (source: AsyncIterable<Buffer>) {
              for await (const chunk of source) {
                arriving.take(chunk.length);
                yield chunk;
              }
            },
            fs.createWriteStream(tmp, { flags: 'wx' }),
          );
          const size = (await fsp.stat(tmp)).size;
          if (size === 0 && !part.filename) {
            // An empty file input in a browser form — not an upload at all.
            await storage.removeTmp(photoId);
            continue;
          }
          sawFile = true;
          let task: Promise<Outcome>;
          if (part.file.truncated) {
            await storage.removeTmp(photoId);
            arriving.drop(size);
            task = Promise.resolve<Outcome>({ kind: 'skipped', label, reason: `is larger than ${MAX_FILE_MB} MB` });
          } else if (size === 0) {
            await storage.removeTmp(photoId);
            task = Promise.resolve<Outcome>({ kind: 'skipped', label, reason: 'is empty' });
          } else {
            task = limit(() => processUpload(photoId, label, size));
            backlog.add(task);
            void task.then(() => backlog.delete(task));
          }
          tasks.push(task);
          if (backlog.size >= MAX_BACKLOG) await Promise.race(backlog);
        }
        outcomes = await Promise.all(tasks);
        const failed = outcomes.find((o) => o.kind === 'failed');
        if (failed && failed.kind === 'failed') throw failed.error;
        // Once the photos are in, who is asking and what they may see are looked up again.
        app.homewickAuth.checkStillAllowed(req);
        albumNow = mustAlbum(req, album.id);
      } catch (err) {
        await cleanUp();
        if ((err as { code?: string }).code === 'FST_FILES_LIMIT') {
          throw httpError(413, 'too_many_files', 'That is too many photos for one upload — send up to 50 at a time');
        }
        // The client went away mid-upload: not a server fault, so don't log it as one.
        if ((err as { code?: string }).code === 'ERR_STREAM_PREMATURE_CLOSE' || req.raw.aborted) {
          throw httpError(400, 'upload_interrupted', 'The upload was interrupted — please try again');
        }
        throw err;
      } finally {
        // Nothing waits between here and the save, so the photos are never left out of both counts.
        arriving.end();
      }

      const imported = outcomes.filter((o): o is Extract<Outcome, { kind: 'imported' }> => o.kind === 'imported');
      const skipped = outcomes.filter((o): o is Extract<Outcome, { kind: 'skipped' }> => o.kind === 'skipped');
      if (imported.length === 0) {
        await cleanUp();
        if (!sawFile) throw badRequest(`No photos were uploaded — choose one or more ${SUPPORTED_FORMATS_LABEL} files`);
        throw badRequest(nothingImportedMessage(skipped));
      }

      const createdAt = nowIso();
      const insert = db.prepare(
        `INSERT INTO photos (id, album_id, caption, width, height, taken_at, favorite, uploaded_by, created_at, original_ext, original_mime, bytes)
         VALUES (?, ?, '', ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      );
      let saved: boolean;
      try {
        saved = db.transaction((): boolean => {
          const current = db.prepare('SELECT date, date_auto_at FROM albums WHERE id = ?').get(album.id) as Pick<AlbumRow, 'date' | 'date_auto_at'> | undefined;
          if (!current) return false; // the album was deleted while the upload was in flight
          // Checked with the real sizes, in the same step as saving: two uploads at once can't both squeeze in.
          quota.check(imported.reduce((n, o) => n + o.bytes, 0));
          for (const { photoId, image, bytes } of imported) {
            insert.run(photoId, album.id, image.width, image.height, image.takenAt, req.auth!.memberId, createdAt, image.originalExt, image.originalMime, bytes);
          }
          // A phone sends a big set a few at a time, in any order: an album with no date of its own takes the earliest of
          // them all.
          const stillDating = current.date_auto_at !== null && Date.parse(createdAt) - Date.parse(current.date_auto_at) < DATING_WINDOW_MS;
          if (!current.date || stillDating) {
            const earliest = imported
              .map((o) => o.image.takenAt)
              .filter((t): t is string => t !== null)
              .sort()[0];
            const day = earliest ? localDate(tz, new Date(earliest)) : null;
            const date = day && (!current.date || day < current.date) ? day : current.date;
            if (date) db.prepare('UPDATE albums SET date = ?, date_auto_at = ? WHERE id = ?').run(date, createdAt, album.id);
          }
          return true;
        })();
      } catch (err) {
        await cleanUp();
        throw err;
      }
      if (!saved) {
        await cleanUp();
        throw notFound('No such album');
      }

      app.bus.publish('albums');
      if (skipped.length) reply.header('x-homewick-skipped', String(skipped.length));
      const n = imported.length;
      record(req, 'created', PHOTO_RECORD, imported[0].photoId, albumNow, `${whoDid(app, req)} added ${n === 1 ? 'a photo' : `${n} photos`} to “${albumNow.title}”`, `/photos/${album.id}`);
      quota.afterUpload();
      const rows = db.prepare(`SELECT * FROM photos WHERE id IN (${imported.map(() => '?').join(',')})`).all(...imported.map((o) => o.photoId)) as PhotoRow[];
      const byId = new Map(rows.map((r) => [r.id, r]));
      return imported.map((o) => toPhoto(byId.get(o.photoId)!)); // in upload order
    });

    /* ─────────────── Photos ─────────────── */

    app.patch<{ Params: { id: string } }>('/api/photos/:id', async (req): Promise<Photo> => {
      const { photo, album: source } = mustPhoto(req, req.params.id);
      const body = parse(photoPatchSchema, req.body ?? {});
      const moving = body.albumId !== undefined && body.albumId !== photo.album_id;
      /** The photo leaves a family album for a private one, where the family no longer sees it. */
      let hiding = false;
      /** Someone else's photo goes from one family album to another: the name of the one it goes to. */
      let movedTo: string | null = null;
      if (moving) {
        const target = albumRow(body.albumId!);
        if (!target || !canSeeAlbum(viewerOf(req), target)) throw badRequest("The album to move this photo to doesn't exist");
        // Moving a photo out of its album takes it away from there, so it follows the same rule as deleting.
        if (!canDeletePhoto(viewerOf(req), photo)) throw forbidden('You can move photos you added. Ask a grown-up to move this one');
        // A private album takes it out of the others' sight, so that is for whoever added it or whose album it is in.
        // Refused before anything is saved, so a caption or favourite sent with it is not saved either.
        const added = !!req.auth!.memberId && photo.uploaded_by === req.auth!.memberId;
        if (target.private === 1 && !added && !isAlbumOwner(viewerOf(req), source)) {
          const maker = source.private === 1 ? source.private_to : source.created_by;
          throw forbidden(`Only the person who added this photo, or ${maker ? 'who made the album' : 'an admin'}, can move it to a private album`);
        }
        hiding = target.private === 1 && source.private !== 1;
        if (!added && source.private !== 1 && target.private !== 1) movedTo = target.title;
      }

      const sets: string[] = [];
      const values: unknown[] = [];
      if (body.caption !== undefined) {
        sets.push('caption = ?');
        values.push(body.caption);
      }
      if (body.favorite !== undefined) {
        sets.push('favorite = ?');
        values.push(body.favorite ? 1 : 0);
      }
      if (moving) {
        sets.push('album_id = ?');
        values.push(body.albumId);
      }
      if (!sets.length) return toPhoto(photo);

      // Files first, then the row; if the row can't follow, the files go back.
      const move = moving ? await storage.movePhoto(stored(photo), body.albumId!) : null;
      let updated: boolean;
      try {
        updated = db.transaction((): boolean => {
          const res = db.prepare(`UPDATE photos SET ${sets.join(', ')} WHERE id = ? AND album_id = ?`).run(...values, photo.id, photo.album_id);
          if (res.changes === 0) return false;
          // It can no longer be the cover of the album it left.
          if (moving) db.prepare('UPDATE albums SET cover_photo_id = NULL WHERE id = ? AND cover_photo_id = ?').run(photo.album_id, photo.id);
          return true;
        })();
      } catch (err) {
        await move?.undo();
        throw err;
      }
      if (!updated) {
        // Deleted or moved by someone else in the meantime.
        await move?.undo();
        throw notFound('No such photo');
      }
      // The line is for those who could see it before, and does not name the private album.
      if (hiding) record(req, 'updated', PHOTO_RECORD, photo.id, source, `${whoDid(app, req)} moved a photo from “${source.title}” into a private album`, `/photos/${source.id}`);
      if (movedTo !== null) record(req, 'updated', PHOTO_RECORD, photo.id, source, `${whoDid(app, req)} moved a photo from “${source.title}” to “${movedTo}”`, `/photos/${source.id}`);
      app.bus.publish('albums');
      return toPhoto(photoRow(photo.id)!);
    });

    app.delete<{ Params: { id: string } }>('/api/photos/:id', async (req) => {
      const { photo, album } = mustPhoto(req, req.params.id);
      if (!canDeletePhoto(viewerOf(req), photo)) throw forbidden('You can delete photos you added. Ask a grown-up to delete this one');
      const trash = app.services.trash;
      db.transaction(() => {
        db.prepare('DELETE FROM photos WHERE id = ?').run(photo.id);
        // The album falls back to its first remaining photo as cover.
        db.prepare('UPDATE albums SET cover_photo_id = NULL WHERE cover_photo_id = ?').run(photo.id);
        if (trash) hold.run('photo', photo.id, photo.album_id, photo.bytes ?? 0, nowIso());
      })();
      if (trash) {
        const title = photo.caption.trim() ? photo.caption.trim() : `A photo from “${album.title}”`;
        trash.put({
          recordType: PHOTO_RECORD,
          recordId: photo.id,
          title,
          snapshot: { photo, albumTitle: album.title } satisfies PhotoSnapshot,
          actor: req,
          // Children see the photos a child added; the others are for a grown-up to put back.
          childrenMayRestore: album.private !== 1 && app.listMembers().some((m) => m.id === photo.uploaded_by && m.role === 'child'),
          ...albumVisibility(album),
        });
      } else {
        await storage.removePhoto(stored(photo));
      }
      record(req, 'deleted', PHOTO_RECORD, photo.id, album, `${whoDid(app, req)} deleted a photo from “${album.title}”`, `/photos/${album.id}`);
      app.bus.publish('albums');
      return { ok: true };
    });

    /* ─────────────── Recently deleted ─────────────── */

    const insertPhoto = (p: PhotoRow) =>
      db
        .prepare(
          `INSERT INTO photos (id, album_id, caption, width, height, taken_at, favorite, uploaded_by, created_at, original_ext, original_mime, bytes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(p.id, p.album_id, p.caption, p.width, p.height, p.taken_at, p.favorite, memberExists(p.uploaded_by) ? p.uploaded_by : null, p.created_at, p.original_ext, p.original_mime, p.bytes);

    /** Putting photos back needs room like adding them, where those waiting in Recently deleted are not counted. */
    const checkRoomFor = (photos: PhotoRow[]) => {
      if (quota.operatorBytes() === null) quota.check(photos.reduce((n, p) => n + (p.bytes ?? 0), 0));
    };

    app.services.trash?.handler(PHOTO_RECORD, {
      module: 'photos',
      // A photo deleted from a family album that has been made private since is as private as the rest of it, and
      // stays so once the album has been deleted.
      membersNow(snapshot) {
        const { photo } = snapshot as PhotoSnapshot;
        const album =
          albumRow(photo?.album_id ?? '') ??
          (db.prepare("SELECT private, private_to FROM photos_held WHERE kind = 'photo' AND id = ?").get(photo?.id ?? '') as Pick<AlbumRow, 'private' | 'private_to'> | undefined);
        if (!album || album.private !== 1) return null;
        return album.private_to && memberExists(album.private_to) ? [album.private_to] : app.listMembers().filter((m) => m.role === 'admin').map((m) => m.id);
      },
      restore(snapshot, by) {
        const { photo, albumTitle } = snapshot as PhotoSnapshot;
        if (!photo?.id) throw badRequest('That photo can’t be put back');
        // Whoever may delete it may put it back.
        if (!canDeletePhoto(by, photo)) throw forbidden('Ask a grown-up to put this photo back');
        if (!db.prepare('SELECT 1 FROM albums WHERE id = ?').get(photo.album_id)) {
          throw httpError(409, 'album_gone', `Put the album “${albumTitle ?? 'it came from'}” back first`);
        }
        checkRoomFor([photo]);
        insertPhoto(photo);
        release.run('photo', photo.id);
        app.bus.publish('albums');
      },
      async purge(snapshot) {
        const { photo } = (snapshot ?? {}) as Partial<PhotoSnapshot>;
        if (!photo?.id) return;
        release.run('photo', photo.id);
        if (photoRow(photo.id)) return; // back in use: keep its files
        await storage.removePhoto(stored(photo));
        if (!db.prepare('SELECT 1 FROM albums WHERE id = ?').get(photo.album_id)) await storage.pruneAlbumDir(photo.album_id);
      },
    });

    app.services.trash?.handler(ALBUM_RECORD, {
      module: 'photos',
      restore(snapshot, by) {
        const { album: a, photos } = snapshot as AlbumSnapshot;
        if (!a?.id) throw badRequest('That album can’t be put back');
        if (!canDeleteAlbum(by, a, photos ?? [])) throw forbidden('Ask a grown-up to put this album back');
        checkRoomFor(photos ?? []);
        // An owner who has left passes a private album to the admins, as if they had left while it was here.
        const privateTo = a.private === 1 && memberExists(a.private_to) ? a.private_to : null;
        db.prepare(
          `INSERT INTO albums (id, title, description, date, event_id, cover_photo_id, created_by, created_at, private, private_to, keep_location)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          a.id,
          a.title,
          a.description,
          a.date,
          a.event_id,
          a.cover_photo_id,
          memberExists(a.created_by) ? a.created_by : null,
          a.created_at,
          a.private ?? 0,
          privateTo,
          privateTo ? (a.keep_location ?? 0) : 0,
        );
        for (const p of photos ?? []) insertPhoto(p);
        release.run('album', a.id);
        app.bus.publish('albums');
        // Its event gets the link back, unless another album has it since. A private album is never named on one.
        if (a.event_id && a.private !== 1 && db.prepare('UPDATE calendar_events SET album_id = ? WHERE id = ? AND album_id IS NULL').run(a.id, a.event_id).changes) {
          app.bus.publish('events');
        }
      },
      async purge(snapshot) {
        const { album: a, photos } = (snapshot ?? {}) as Partial<AlbumSnapshot>;
        if (!a?.id) return;
        release.run('album', a.id);
        for (const p of photos ?? []) if (!photoRow(p.id)) await storage.removePhoto(stored(p));
        if (db.prepare('SELECT 1 FROM albums WHERE id = ?').get(a.id)) return;
        // Photos deleted from this album earlier may still be waiting to be put back: leave the folder to them.
        const waiting = db.prepare("SELECT 1 FROM photos_held WHERE kind = 'photo' AND album_id = ?").get(a.id);
        if (!waiting) await storage.removeAlbum(a.id);
      },
    });

    /* ─────────────── Slideshow & memories ─────────────── */

    app.get<{ Querystring: { limit?: string } }>('/api/photos/slideshow', async (req): Promise<Photo[]> => {
      const asked = req.query.limit ? Number(req.query.limit) : NaN;
      const max = Number.isFinite(asked) ? Math.min(SLIDESHOW_MAX, Math.max(1, Math.floor(asked))) : SLIDESHOW_DEFAULT;
      // The slideshow is the family's (it runs on the wall display): private albums never join it.
      const rows = db
        .prepare('SELECT p.id, p.favorite, COALESCE(p.taken_at, p.created_at) AS at FROM photos p JOIN albums a ON a.id = p.album_id WHERE a.private = 0')
        .all() as { id: string; favorite: number; at: string }[];
      // Asked again within the same few hours, a screen gets the same photos in the same order, so it can show them all
      // before any comes round again and finds them already saved. Each screen has an order of its own.
      const block = Math.floor(Date.now() / SLIDESHOW_BLOCK_MS);
      const seed = `${req.homewickDisplay?.id ?? ''}|${block}|`;
      const picked = pickSlideshow(
        rows.map((r) => ({ id: r.id, favorite: r.favorite === 1, at: r.at })),
        max,
        (p) => seededDraw(seed + p.id),
        block * SLIDESHOW_BLOCK_MS,
      );
      return picked.map((p) => toPhoto(photoRow(p.id)!));
    });

    app.get('/api/photos/memories', async (req): Promise<Photo[]> => {
      const tz = timezone();
      const today = localDate(tz);
      const viewer = viewerOf(req);
      const oldest = db
        .prepare(`SELECT MIN(COALESCE(substr(p.taken_at, 1, 4), substr(a.date, 1, 4))) AS year FROM photos p JOIN albums a ON a.id = p.album_id`)
        .get() as { year: string | null };
      if (!oldest.year) return [];
      const thisYear = Number(today.slice(0, 4));
      // One year of slack: taken_at is stored in UTC, the windows are household-local.
      const oldestYear = Math.max(Number(oldest.year) - 1, thisYear - 150);

      const inWindow = db.prepare(
        `SELECT p.*, a.date AS album_date, a.private AS album_private, a.private_to AS album_private_to FROM photos p JOIN albums a ON a.id = p.album_id
         WHERE (p.taken_at IS NOT NULL AND p.taken_at >= ? AND p.taken_at < ?)
            OR (p.taken_at IS NULL AND a.date IS NOT NULL AND a.date >= ? AND a.date <= ?)`,
      );
      const out: Photo[] = [];
      for (const w of memoryWindows(today, oldestYear)) {
        const fromUtc = zonedToUtc(tz, w.from).toISOString();
        const toUtc = zonedToUtc(tz, addDays(w.to, 1)).toISOString();
        const rows = (inWindow.all(fromUtc, toUtc, w.from, w.to) as (PhotoRow & { album_date: string | null; album_private: number; album_private_to: string | null })[]).filter((r) =>
          canSeeAlbum(viewer, { private: r.album_private, private_to: r.album_private_to }),
        );
        const ranked = rows
          .map((row) => {
            const day = row.taken_at ? localDate(tz, new Date(row.taken_at)) : row.album_date!;
            return { row, day, distance: dayDistance(day, w.anniversary), at: row.taken_at ?? `${day}T00:00:00.000Z` };
          })
          // Closest to today's date first, favourites ahead within a day, then in the order they were taken.
          .sort((a, b) => a.distance - b.distance || b.row.favorite - a.row.favorite || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        for (const r of ranked) {
          out.push({ ...toPhoto(r.row), memoryDate: r.day, memoryYear: w.year });
          if (out.length >= MEMORY_LIMIT) return out;
        }
      }
      return out;
    });

    /* ─────────────── Media ─────────────── */

    app.get<{ Params: { id: string; variant: string }; Querystring: { download?: string } }>('/media/photos/:id/:variant', async (req, reply) => {
      const { id, variant } = req.params;
      const medium = variant === 'medium';
      if (!medium && !isVariant(variant)) throw notFound('No such photo');
      // The file addresses follow the same switches as the photo lists: Photos switched off, or a wall display not set up to show it.
      if (!app.moduleEnabled('photos')) throw httpError(404, 'module_off', 'This part of Homewick is switched off');
      const shown = req.auth!.role === 'display' ? req.homewickDisplay?.config.areas : null;
      if (shown && !shown.includes('photos')) throw httpError(403, 'display_area_off', 'This display isn’t set up to show that');
      const { photo, album } = mustPhoto(req, id);
      // The medium copy is made from the display rendition each time (browsers keep it), so there is no extra file to store, back up or delete.
      const file = storage.file(stored(photo), medium ? 'display' : variant);
      let size: number;
      try {
        const stat = await fsp.stat(file);
        if (!stat.isFile()) throw new Error('not a file');
        size = stat.size;
      } catch {
        throw notFound('That photo file is missing');
      }

      const isOriginal = variant === 'original';
      // Only the owner of a private album who chose it gets the location back, and only in photos they added themselves.
      const keep =
        isOriginal &&
        album.private === 1 &&
        album.keep_location === 1 &&
        album.private_to !== null &&
        album.private_to === req.auth!.memberId &&
        photo.uploaded_by === req.auth!.memberId;
      // A rendition's bytes never change, but who may see it can (an album made private, a device removed), so a browser
      // keeps one for an hour at most, and asks every time for a private album's. An original can come with or without
      // its location as the album's setting changes, so the browser must ask again.
      const etag = `"${photo.id}-${variant}${isOriginal ? (keep ? '-k' : '-c') : ''}"`;
      reply.header('Cache-Control', isOriginal || album.private === 1 ? 'private, no-cache' : 'private, max-age=3600');
      reply.header('ETag', etag);
      reply.header('X-Content-Type-Options', 'nosniff');
      if (req.headers['if-none-match'] === etag) return reply.status(304).send();

      let ext = isOriginal ? photo.original_ext : RENDITION_EXT;
      let type = isOriginal ? photo.original_mime : RENDITION_MIME;
      let body: Buffer | fs.ReadStream;
      if (isOriginal && !keep) {
        try {
          const clean = await prepareOriginal(app, req, reply, async () => withoutLocation(await fsp.readFile(file)));
          body = clean.data;
          size = clean.data.length;
          if (clean.ext && clean.mime) {
            ext = clean.ext;
            type = clean.mime;
          }
        } catch (err) {
          if (err instanceof HttpError) throw err; // the queue's own answer: busy, try again
          app.log.error({ err, id: photo.id }, 'photos: could not take the location out of an original');
          throw httpError(500, 'location', 'This photo could not be made safe to share. Try the full-size copy instead.');
        }
      } else {
        let smaller: Buffer | null = null;
        if (medium && Math.max(photo.width, photo.height) > MEDIUM_MAX) {
          const who = req.auth!.memberId ?? req.auth!.sessionId;
          // With the line full (or nobody left waiting), the display copy goes as it is.
          smaller = await mediumQueue(who, () => mediumCopy(file), () => reply.raw.destroyed || req.raw.socket.destroyed === true).catch(() => null);
        }
        if (smaller) size = smaller.length;
        body = smaller ?? fs.createReadStream(file);
      }
      const disposition = req.query.download !== undefined && req.query.download !== '0' ? 'attachment' : 'inline';
      reply.header('Content-Disposition', `${disposition}; filename="photo-${photo.id}.${ext}"`);
      reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
      reply.header('Content-Length', size);
      reply.type(type);
      return reply.send(body);
    });

    /* ─────────────── Search ─────────────── */

    app.services.search?.provider('photos', (q, viewer) => {
      if (viewer.role === 'display') return [];
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const hits: SearchHit[] = [];
      const albums = db.prepare(`${ALBUM_SELECT} WHERE a.title LIKE ? ESCAPE '\\' ORDER BY a.created_at DESC LIMIT 60`).all(like) as AlbumRow[];
      for (const a of albums) {
        if (!canSeeAlbum(viewer, a)) continue;
        hits.push({
          module: 'photos',
          type: 'album',
          id: a.id,
          title: a.title,
          subtitle: `${a.private ? 'Private album' : 'Album'} · ${a.photo_count} photo${a.photo_count === 1 ? '' : 's'}`,
          url: `/photos/${a.id}`,
          date: a.date ?? a.created_at.slice(0, 10),
          ...albumVisibility(a),
        });
      }
      const photos = db
        .prepare(
          `SELECT p.id, p.album_id, p.caption, p.taken_at, p.created_at, a.title AS album_title, a.private, a.private_to
             FROM photos p JOIN albums a ON a.id = p.album_id
            WHERE p.caption != '' AND p.caption LIKE ? ESCAPE '\\' ORDER BY p.created_at DESC LIMIT 120`,
        )
        .all(like) as { id: string; album_id: string; caption: string; taken_at: string | null; created_at: string; album_title: string; private: number; private_to: string | null }[];
      for (const p of photos) {
        if (!canSeeAlbum(viewer, p)) continue;
        hits.push({
          module: 'photos',
          type: 'photo',
          id: p.id,
          title: p.caption,
          subtitle: `Photo in ${p.album_title}`,
          url: `/photos/${p.album_id}/p/${p.id}`,
          date: (p.taken_at ?? p.created_at).slice(0, 10),
          ...albumVisibility(p),
        });
        if (hits.length >= 60) break;
      }
      return hits;
    });

    /* ─────────────── People leaving, tidying up ─────────────── */

    // A private album outlives its owner: it passes to the admins (still private, locations removed again).
    app.services.members?.onRemoved((memberId) => {
      const res = db.prepare('UPDATE albums SET private_to = NULL, keep_location = 0 WHERE private = 1 AND private_to = ?').run(memberId);
      if (res.changes) app.bus.publish('albums');
    });

    // Files that belong to no photo (a crash mid-upload, a database restored without its folder…), never those
    // of anything waiting in Recently deleted, and never anything less than a day old.
    app.scheduler.every('photos-orphans', 6 * 60 * 60_000, async () => {
      const photoInUse = db.prepare("SELECT 1 FROM photos WHERE id = ? UNION ALL SELECT 1 FROM photos_held WHERE kind = 'photo' AND id = ?");
      const albumInUse = db.prepare(
        "SELECT 1 FROM albums WHERE id = ? UNION ALL SELECT 1 FROM photos_held WHERE album_id = ? UNION ALL SELECT 1 FROM photos WHERE album_id = ?",
      );
      const removed = await sweepPhotoOrphans(storage, {
        photo: (id) => photoInUse.get(id, id) !== undefined,
        album: (id) => albumInUse.get(id, id, id) !== undefined,
      });
      if (removed) app.log.info({ removed }, 'photos: removed files that belonged to nothing');
    });
  },
};

export default mod;
