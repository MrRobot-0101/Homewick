/**
 * Upload queue for attachments. Lives at module level (not in a component) so a
 * file keeps going if the sheet it was added from is closed, and the record shows
 * where it has got to when it is opened again.
 *
 * Files go one per request, one at a time: each gets its own progress and, if the
 * server will not take it, its own explanation.
 *
 * A file belongs to whoever picked it: only they see it in the queue, and it is only sent while they are signed in.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { CHANGE_OWNER_HEADER, REQUEST_ID_HEADER, REQUEST_IN_PROGRESS, SIGNED_IN_CHANGED, type ApiError, type Attachment, type ID } from '@homewick/shared';
import { ApiRequestError } from '../../lib/api';
import { queryClient } from '../../lib/queryClient';
import { newRequestId } from '../../lib/requestId';
import { noteChange } from '../../lib/freshness';
import { onDropUnsent, onSessionOwner, sessionOwner } from '../../lib/sessionOwner';
import { addToCache, keys } from './api';
import { MAX_FILE_BYTES } from './format';
import { holdUpdatesWhile } from '../../pwa/busy';

export type UploadStatus = 'queued' | 'uploading' | 'error';

export interface UploadItem {
  id: number;
  ownerType: string;
  ownerId: ID;
  name: string;
  size: number;
  status: UploadStatus;
  /** 0–1 of the bytes sent. */
  progress: number;
  error: string | null;
  /** Worth another go: the connection dropped or the server stumbled (not: the file was refused). */
  retryable: boolean;
}

interface Job extends UploadItem {
  owner: string | null;
  file: File;
  label: string | null;
  xhr: XMLHttpRequest | null;
  /** Sent with every try, so a try whose answer was lost does not add the file twice. */
  requestId: string;
}

let jobs: Job[] = [];
let snapshot: UploadItem[] = [];
let nextId = 1;
let running = false;
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = jobs.filter((j) => j.owner === sessionOwner()).map(({ id, ownerType, ownerId, name, size, status, progress, error, retryable }) => ({ id, ownerType, ownerId, name, size, status, progress, error, retryable }));
  syncUnloadGuard();
  listeners.forEach((l) => l());
}

function update(id: number, patch: Partial<Pick<Job, 'status' | 'progress' | 'error' | 'xhr' | 'retryable'>>): void {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
  publish();
}

const isActive = (s: UploadStatus) => s === 'queued' || s === 'uploading';

/* A new version of the app waits while files are going up. Failed ones, and another person's, do not hold it. */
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

class Cancelled extends Error {}

/** One file, as multipart, with progress. (fetch cannot report upload progress; XMLHttpRequest can.) */
function send(job: Job, onProgress: (fraction: number) => void): Promise<Attachment[]> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    // The owner goes first so the server can refuse before it takes in the file.
    form.append('ownerType', job.ownerType);
    form.append('ownerId', job.ownerId);
    if (job.label) form.append('label', job.label);
    form.append('file', job.file, job.name);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/attachments');
    if (job.owner) xhr.setRequestHeader(CHANGE_OWNER_HEADER, job.owner);
    xhr.setRequestHeader(REQUEST_ID_HEADER, job.requestId);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: unknown = undefined;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(Array.isArray(data) ? (data as Attachment[]) : []);
        return;
      }
      const err = data as ApiError | undefined;
      if (xhr.status === 401 && err?.error === 'unauthenticated') window.dispatchEvent(new Event('homewick:unauthenticated'));
      reject(new ApiRequestError(xhr.status, err?.error ?? 'error', err?.message ?? `Request failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new ApiRequestError(0, 'offline', "Can't reach Homewick — check your connection"));
    xhr.onabort = () => reject(new Cancelled());
    update(job.id, { xhr });
    xhr.send(form);
  });
}

function messageFor(err: unknown, job: Job): string {
  if (err instanceof ApiRequestError) {
    if (err.status === 413) return 'This file is too large to add';
    // The server names the file ("scan.html" isn't a kind of file…); the row already shows it.
    for (const lead of [`"${job.name}" `, `${job.name} `]) {
      if (err.message.startsWith(lead)) {
        const rest = err.message.slice(lead.length).replace(/\.$/, '');
        return rest.charAt(0).toUpperCase() + rest.slice(1);
      }
    }
    const generic = /^"[^"]*" (.+?)\.?$/.exec(err.message);
    if (generic) return generic[1].charAt(0).toUpperCase() + generic[1].slice(1);
    return err.message;
  }
  return err instanceof Error && err.message ? err.message : 'That did not upload — please try again';
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = jobs.find((j) => j.status === 'queued' && j.owner === sessionOwner());
      if (!job) break;
      update(job.id, { status: 'uploading', progress: 0, error: null });
      try {
        const added = await send(job, (progress) => update(job.id, { progress }));
        noteChange();
        // Stop any in-flight refetch from overwriting the cache with a list that predates this file.
        await queryClient.cancelQueries({ queryKey: keys.list(job.ownerType, job.ownerId) });
        // Somebody else may have signed in while it was going up: the answer was for the person who sent it.
        if (job.owner === sessionOwner()) addToCache(queryClient, added);
        jobs = jobs.filter((j) => j.id !== job.id);
        publish();
        void queryClient.invalidateQueries({ queryKey: keys.all });
      } catch (err) {
        if (err instanceof Cancelled) {
          jobs = jobs.filter((j) => j.id !== job.id);
          publish();
        } else {
          if (err instanceof ApiRequestError && err.code === SIGNED_IN_CHANGED) void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
          // A refusal (wrong kind of file, too big, not allowed) will be refused again; only offer to retry the rest.
          const refused = err instanceof ApiRequestError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.code !== REQUEST_IN_PROGRESS;
          update(job.id, { status: 'error', error: messageFor(err, job), xhr: null, retryable: !refused });
        }
      }
    }
  } finally {
    running = false;
  }
}

/* ───────── Public API ───────── */

/** Queue files for a record. `label` (e.g. "Receipt") is given to each of them. */
export function enqueueUploads(ownerType: string, ownerId: ID, files: { file: File; name?: string }[], label: string | null): void {
  if (!files.length) return;
  jobs = [
    ...jobs,
    ...files.map(({ file, name }): Job => {
      const tooBig = file.size > MAX_FILE_BYTES;
      return {
        id: nextId++,
        owner: sessionOwner(),
        ownerType,
        ownerId,
        name: name || file.name || 'File',
        size: file.size,
        status: tooBig ? 'error' : 'queued',
        progress: 0,
        error: tooBig ? 'This file is over 40 MB — too large to add' : null,
        retryable: false,
        file,
        label,
        xhr: null,
        requestId: newRequestId(),
      };
    }),
  ];
  publish();
  void pump();
}

export function retryUpload(id: number): void {
  const job = jobs.find((j) => j.id === id);
  if (!job || job.status !== 'error' || !job.retryable) return;
  update(id, { status: 'queued', progress: 0, error: null });
  void pump();
}

/** Forget a failed or waiting file, or stop one that is on its way. */
export function dismissUpload(id: number): void {
  const job = jobs.find((j) => j.id === id);
  if (!job) return;
  if (job.status === 'uploading' && job.xhr) {
    job.xhr.abort(); // the queue drops it when the abort lands
    return;
  }
  jobs = jobs.filter((j) => j.id !== id);
  publish();
}

onSessionOwner(() => {
  publish();
  void pump();
});

/* Signed out on purpose (or this browser stopped being trusted): their files go, one on its way included. */
onDropUnsent((who) => {
  const gone = jobs.filter((j) => who === null || j.owner === who);
  if (!gone.length) return;
  jobs = jobs.filter((j) => !gone.includes(j));
  publish();
  for (const j of gone) j.xhr?.abort();
});

/** The signed-in person's files that have not been added yet (the sign-out question mentions them). */
export function useWaitingUploadCount(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).filter((i) => i.status !== 'error' || i.retryable).length;
}

const reported = new Set<number>();
/** True the first time it is asked about a failed upload, so two views of one record do not both announce it. */
export function claimFailure(id: number): boolean {
  if (reported.has(id)) return false;
  reported.add(id);
  return true;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getSnapshot = () => snapshot;

/** Live uploads (waiting, sending or failed) for one record. */
export function useUploads(ownerType: string, ownerId: ID): UploadItem[] {
  const all = useSyncExternalStore(subscribe, getSnapshot);
  return useMemo(() => all.filter((i) => i.ownerType === ownerType && i.ownerId === ownerId), [all, ownerType, ownerId]);
}
