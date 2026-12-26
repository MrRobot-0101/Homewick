/**
 * Upload queue for photos. Lives at module level (not in a component) so an
 * upload keeps going while the family wander round the rest of the app, and
 * the album shows where it has got to when they come back.
 *
 * Files are downscaled one at a time, then sent three per request. When a
 * whole request is rejected the batch is retried file by file, so one bad
 * photo never takes its neighbours down with it.
 *
 * A photo belongs to whoever picked it: only they see it in the queue, and it is only sent while they are signed in.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { CHANGE_OWNER_HEADER, REQUEST_ID_HEADER, REQUEST_IN_PROGRESS, SIGNED_IN_CHANGED, type ID, type Photo } from '@homewick/shared';
import { apiRequest, ApiRequestError } from '../../lib/api';
import { queryClient } from '../../lib/queryClient';
import { newRequestId } from '../../lib/requestId';
import { onDropUnsent, onSessionOwner, sessionOwner } from '../../lib/sessionOwner';
import { addPhotosToCache, keys } from './data';
import { holdUpdatesWhile } from '../../pwa/busy';
import { prepareImage, type Prepared } from './prepare';
import { pathId } from '../../lib/apiPath';

const BATCH_SIZE = 3;
/** The server refuses anything bigger than this, so don't spend mobile data finding out. */
const MAX_FILE_BYTES = 40 * 1024 * 1024;

export type UploadStatus = 'queued' | 'preparing' | 'uploading' | 'done' | 'error';

export interface UploadItem {
  id: number;
  albumId: ID;
  name: string;
  size: number;
  status: UploadStatus;
  error: string | null;
}

interface Job extends UploadItem {
  owner: string | null;
  file: File;
  /** The downscaled file (and what the browser made of it), kept so a retry doesn't redo the work. */
  prepared: Prepared | null;
  /**
   * The id of the request these photos went in, when it may have reached the server: they are tried again together
   * under it, so a lost answer does not add them twice.
   */
  requestId: string | null;
}

let jobs: Job[] = [];
let snapshot: UploadItem[] = [];
let nextId = 1;
let running = false;
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = jobs.filter((j) => j.owner === sessionOwner()).map(({ id, albumId, name, size, status, error }) => ({ id, albumId, name, size, status, error }));
  syncUnloadGuard();
  listeners.forEach((l) => l());
}

function update(ids: number[], patch: Partial<Pick<Job, 'status' | 'error' | 'prepared' | 'requestId'>>): void {
  jobs = jobs.map((j) => (ids.includes(j.id) ? { ...j, ...patch } : j));
  publish();
}

const isActive = (s: UploadStatus) => s === 'queued' || s === 'preparing' || s === 'uploading';

/* A new version of the app waits while photos are going up. Failed ones, and another person's, do not hold it. */
holdUpdatesWhile(() => jobs.some((j) => isActive(j.status) && j.owner === sessionOwner()));

/* Warn before closing the tab mid-upload. */
let guarding = false;
const onBeforeUnload = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = '';
};
function syncUnloadGuard(): void {
  const need = jobs.some((j) => isActive(j.status));
  if (need === guarding) return;
  guarding = need;
  if (need) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
}

const UNREADABLE = "Couldn't open this photo. Try a JPEG.";

function messageFor(err: unknown, job: Job): string {
  if (err instanceof ApiRequestError) {
    // The photos may have arrived before the connection went.
    if (err.status === 0) return 'Couldn’t confirm this was added. Check your connection and try again.';
    if (err.status === 413) return 'This photo is too large to upload';
    // The server names the file ("IMG_1.heic is a HEIC photo…"); the row already shows it.
    for (const lead of [`"${job.name}" `, `“${job.name}” `, `${job.name} `]) {
      if (err.message.startsWith(lead)) {
        const rest = err.message.slice(lead.length).replace(/\.$/, '');
        return rest.charAt(0).toUpperCase() + rest.slice(1);
      }
    }
    return err.message;
  }
  return err instanceof Error && err.message ? err.message : 'Upload failed';
}

/**
 * The server skips files it can't read and returns only the photos it made,
 * without saying which were which. Work it out from the pixel sizes we saw
 * when preparing each file. Returns the jobs that were left out.
 */
function findSkipped(batch: Job[], photos: Photo[]): Job[] {
  const missing = batch.length - photos.length;
  if (missing <= 0) return [];
  const unmatched = [...batch];
  for (const photo of photos) {
    const at = unmatched.findIndex((j) => {
      const p = j.prepared;
      return Boolean(p && p.width > 0 && ((p.width === photo.width && p.height === photo.height) || (p.width === photo.height && p.height === photo.width)));
    });
    if (at >= 0) unmatched.splice(at, 1);
  }
  // Files the browser couldn't decode either are the likeliest casualties.
  unmatched.sort((a, b) => Number(Boolean(a.prepared?.width)) - Number(Boolean(b.prepared?.width)));
  return unmatched.slice(0, missing);
}

async function send(albumId: ID, batch: Job[], requestId: string): Promise<Photo[]> {
  const form = new FormData();
  for (const job of batch) {
    const file = job.prepared?.file ?? job.file;
    form.append('photos', file, file.name);
  }
  const owner = batch[0]!.owner;
  const headers = { [REQUEST_ID_HEADER]: requestId, ...(owner ? { [CHANGE_OWNER_HEADER]: owner } : {}) };
  const photos = await apiRequest<Photo[]>('POST', `/api/albums/${pathId(albumId)}/photos`, form, { headers });
  return Array.isArray(photos) ? photos : [];
}

async function landed(albumId: ID, photos: Photo[]): Promise<void> {
  if (!photos.length) return;
  // Stop any in-flight refetch from overwriting the cache with a list that predates these photos.
  await queryClient.cancelQueries({ queryKey: keys.detail(albumId) });
  addPhotosToCache(queryClient, albumId, photos);
  void queryClient.invalidateQueries({ queryKey: keys.all });
}

async function uploadBatch(albumId: ID, batch: Job[]): Promise<void> {
  const ids = batch.map((j) => j.id);
  // Signed out, or somebody else signed in, since it was picked: it waits for its own person.
  if (batch[0]!.owner !== sessionOwner()) return update(ids, { status: 'queued' });
  const requestId = batch[0]!.requestId ?? newRequestId();
  update(ids, { requestId });
  try {
    const photos = await send(albumId, batch, requestId);
    const skipped = findSkipped(batch, photos).map((j) => j.id);
    // The server answered without these, so another try is a new request.
    update(skipped, { status: 'error', error: UNREADABLE, requestId: null });
    update(
      ids.filter((id) => !skipped.includes(id)),
      { status: 'done', error: null },
    );
    if (batch[0]!.owner === sessionOwner()) await landed(albumId, photos);
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === SIGNED_IN_CHANGED) void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
    // No answer, or one that does not say whether the photos were saved (a proxy's, or "still being saved").
    const unsure = err instanceof ApiRequestError && (err.status === 0 || err.status === 401 || [502, 503, 504].includes(err.status) || err.status >= 520 || err.code === REQUEST_IN_PROGRESS);
    if (batch.length > 1 && !unsure) {
      // Something in this batch upset the server — send them one by one to find out which.
      for (const job of batch) await uploadBatch(albumId, [{ ...job, requestId: null }]);
      return;
    }
    for (const job of batch) update([job.id], { status: 'error', error: messageFor(err, job), ...(unsure ? {} : { requestId: null }) });
  }
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const first = jobs.find((j) => j.status === 'queued' && j.owner === sessionOwner());
      if (!first) break;
      // Photos that went together before go together again; the others are taken up to three at a time.
      const waiting = jobs.filter((j) => j.status === 'queued' && j.albumId === first.albumId && j.owner === first.owner && j.requestId === first.requestId);
      const batchIds = (first.requestId ? waiting : waiting.slice(0, BATCH_SIZE)).map((j) => j.id);

      update(batchIds, { status: 'preparing' });
      for (const id of batchIds) {
        const job = jobs.find((j) => j.id === id);
        if (!job || job.prepared) continue;
        const prepared = await prepareImage(job.file);
        update([id], { prepared });
      }

      const tooBig = jobs.filter((j) => batchIds.includes(j.id) && (j.prepared?.file ?? j.file).size > MAX_FILE_BYTES).map((j) => j.id);
      update(tooBig, { status: 'error', error: 'Over 40 MB, too large to add' });

      const batch = jobs.filter((j) => batchIds.includes(j.id) && !tooBig.includes(j.id));
      if (!batch.length) continue;
      update(
        batch.map((j) => j.id),
        { status: 'uploading' },
      );
      // Files this browser couldn't decode (HEIC, RAW…) travel alone, so if the server
      // can't read them either its explanation lands on exactly the right file.
      const readable = batch.filter((j) => j.prepared && j.prepared.width > 0);
      const doubtful = batch.filter((j) => !readable.includes(j));
      if (readable.length) await uploadBatch(first.albumId, readable);
      for (const job of doubtful) await uploadBatch(first.albumId, [job]);
    }
  } finally {
    running = false;
  }
  void queryClient.invalidateQueries({ queryKey: keys.all });
}

/* ───────── Public API ───────── */

/** Does this look like something we should try to upload as a photo? */
export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif|avif|tiff?|bmp)$/i.test(file.name);
}

/** Queue files for an album. Returns how many were accepted (non-images are skipped). */
export function enqueueUploads(albumId: ID, files: File[]): number {
  const images = files.filter(isImageFile);
  if (!images.length) return 0;
  // A fresh batch starts a fresh count for this album.
  const owner = sessionOwner();
  jobs = jobs.filter((j) => !(j.albumId === albumId && j.status === 'done' && j.owner === owner));
  jobs = [
    ...jobs,
    ...images.map((file): Job => ({ id: nextId++, owner, albumId, name: file.name || 'Photo', size: file.size, status: 'queued', error: null, file, prepared: null, requestId: null })),
  ];
  publish();
  void pump();
  return images.length;
}

export function retryUpload(id: number): void {
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  const together = job.requestId ? jobs.filter((j) => j.requestId === job.requestId && j.status === 'error') : [job];
  update(
    together.map((j) => j.id),
    { status: 'queued', error: null },
  );
  void pump();
}

export function retryFailed(albumId: ID): void {
  update(
    jobs.filter((j) => j.albumId === albumId && j.status === 'error' && j.owner === sessionOwner()).map((j) => j.id),
    { status: 'queued', error: null },
  );
  void pump();
}

/** Forget a failed (or still waiting) file. */
export function dismissUpload(id: number): void {
  jobs = jobs.filter((j) => j.id !== id || j.status === 'preparing' || j.status === 'uploading');
  publish();
}

/** Clear everything that is no longer in flight for an album. */
export function clearFinished(albumId: ID): void {
  jobs = jobs.filter((j) => j.albumId !== albumId || j.owner !== sessionOwner() || isActive(j.status));
  publish();
}

onSessionOwner(() => {
  publish();
  void pump();
});

/* Signed out on purpose (or this browser stopped being trusted): their photos go. */
onDropUnsent((who) => {
  jobs = jobs.filter((j) => who !== null && j.owner !== who);
  publish();
});

/** The signed-in person's photos that have not been added yet (the sign-out question mentions them). */
export function useWaitingPhotoCount(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).filter((i) => i.status !== 'done').length;
}

export interface UploadSummary {
  items: UploadItem[];
  total: number;
  done: number;
  failed: UploadItem[];
  /** Still waiting, resizing or sending. */
  active: number;
  /** True while the first files are still being resized and nothing has been sent yet. */
  preparingOnly: boolean;
  /** 0–1: share of files that have finished one way or the other. */
  progress: number;
}

function summarise(items: UploadItem[]): UploadSummary {
  const done = items.filter((i) => i.status === 'done').length;
  const failed = items.filter((i) => i.status === 'error');
  const active = items.filter((i) => isActive(i.status)).length;
  const uploading = items.some((i) => i.status === 'uploading');
  return {
    items,
    total: items.length,
    done,
    failed,
    active,
    preparingOnly: active > 0 && !uploading && done === 0 && items.some((i) => i.status === 'preparing'),
    progress: items.length ? (done + failed.length) / items.length : 0,
  };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getSnapshot = () => snapshot;

/** Live upload state for one album. */
export function useAlbumUploads(albumId: ID | undefined): UploadSummary {
  const all = useSyncExternalStore(subscribe, getSnapshot);
  return useMemo(() => summarise(all.filter((i) => i.albumId === albumId)), [all, albumId]);
}

/** Albums that have uploads in flight right now, with how far along each is. */
export function useActiveUploads(): { albumId: ID; summary: UploadSummary }[] {
  const all = useSyncExternalStore(subscribe, getSnapshot);
  return useMemo(() => {
    const byAlbum = new Map<ID, UploadItem[]>();
    for (const item of all) byAlbum.set(item.albumId, [...(byAlbum.get(item.albumId) ?? []), item]);
    return [...byAlbum.entries()].map(([albumId, items]) => ({ albumId, summary: summarise(items) })).filter((x) => x.summary.active > 0 || x.summary.failed.length > 0);
  }, [all]);
}
