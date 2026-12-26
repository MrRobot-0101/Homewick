/** Photos data layer: query keys, fetch hooks and mutations (every key starts with the `albums` topic). */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Album, AlbumInput, AlbumWithPhotos, CalendarEvent, ID, Photo } from '@homewick/shared';
import { api, ApiRequestError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { forgetOfflineCopies } from '../../pwa';
import { isOwnError } from '../../pwa/cachePolicy';
import { toastError } from '../../ui';
import { pathId } from '../../lib/apiPath';

/**
 * Who may delete (or move out) what — the server checks the same: grown-ups anything; a child only photos they
 * added, and an album only if they made it and every photo in it is theirs.
 */
export function useRemoveRights() {
  const { isAdult, me } = useAuth();
  const mine = (p: Pick<Photo, 'uploadedBy'>) => !!me && p.uploadedBy === me.id;
  return {
    photo: (p: Pick<Photo, 'uploadedBy'>) => isAdult || mine(p),
    album: (a: Pick<Album, 'createdBy'>, photos: Pick<Photo, 'uploadedBy'>[]) => isAdult || (!!me && a.createdBy === me.id && photos.every(mine)),
  };
}

/**
 * Which photos may go from this album into a private one: those you added, or any of them in an album you made (an
 * admin, once its maker has left). The server has the same rule.
 */
export function useHideRights() {
  const { isAdult, isAdmin, me } = useAuth();
  return (from: Pick<Album, 'private' | 'ownerless' | 'createdBy'>, photo: Pick<Photo, 'uploadedBy'>): boolean => {
    if (!isAdult || !me) return false;
    if (photo.uploadedBy === me.id) return true;
    // A private album you can see is your own, unless its owner has left.
    if (from.private) return !from.ownerless || isAdmin;
    return from.createdBy ? from.createdBy === me.id : isAdmin;
  };
}

export const keys = {
  all: ['albums'] as const,
  list: ['albums', 'list'] as const,
  detail: (id: ID) => ['albums', 'detail', id] as const,
  memories: ['albums', 'memories'] as const,
};

export function useAlbums() {
  return useQuery({ queryKey: keys.list, queryFn: () => api.get<Album[]>('/api/albums') });
}

export function useAlbum(id: ID | undefined) {
  return useQuery({
    queryKey: keys.detail(id ?? ''),
    queryFn: async () => {
      const album = await api.get<AlbumWithPhotos>(`/api/albums/${pathId(id)}`);
      // Only the album asked for is shown, with the buttons that act on it.
      if (album?.id !== id) throw new ApiRequestError(404, 'not_found', 'Not found');
      return album;
    },
    enabled: Boolean(id),
  });
}

export function useMemories() {
  return useQuery({
    queryKey: keys.memories,
    queryFn: () => api.get<Photo[]>('/api/photos/memories'),
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/* ───────── Cache helpers ───────── */

/** Apply `fn` to one photo wherever it is cached (its album and the memories strip). */
function patchPhotoInCache(qc: QueryClient, photo: Pick<Photo, 'id' | 'albumId'>, fn: (p: Photo) => Photo): void {
  qc.setQueryData<AlbumWithPhotos>(keys.detail(photo.albumId), (a) => (a ? { ...a, photos: a.photos.map((p) => (p.id === photo.id ? fn(p) : p)) } : a));
  qc.setQueryData<Photo[]>(keys.memories, (list) => list?.map((p) => (p.id === photo.id ? fn(p) : p)));
}

function removePhotosFromCache(qc: QueryClient, albumId: ID, ids: ID[]): void {
  const gone = new Set(ids);
  qc.setQueryData<AlbumWithPhotos>(keys.detail(albumId), (a) => {
    if (!a) return a;
    const photos = a.photos.filter((p) => !gone.has(p.id));
    return { ...a, photos, photoCount: photos.length };
  });
  qc.setQueryData<Photo[]>(keys.memories, (list) => list?.filter((p) => !gone.has(p.id)));
}

/** Add freshly uploaded photos to the cached album so they show up straight away. */
export function addPhotosToCache(qc: QueryClient, albumId: ID, added: Photo[]): void {
  qc.setQueryData<AlbumWithPhotos>(keys.detail(albumId), (a) => {
    if (!a) return a;
    const have = new Set(a.photos.map((p) => p.id));
    const photos = [...a.photos, ...added.filter((p) => !have.has(p.id))];
    return { ...a, photos, photoCount: photos.length, coverUrl: a.coverUrl ?? photos[0]?.thumbUrl ?? null };
  });
}

/** The server refused this album or photo to this person: it was deleted, or made private by someone else. */
export const isAccessDenied = (err: unknown): boolean => err instanceof ApiRequestError && (err.status === 403 || err.status === 404) && isOwnError(err.data);

/**
 * Forget an album this person can no longer see: its cached details are removed (not just marked
 * stale, so nothing keeps showing them), it leaves the albums list and its photos leave every photo
 * list (memories, the wall display's slideshow), and this device's offline copies are dropped.
 */
export function forgetAlbum(qc: QueryClient, album: AlbumWithPhotos): void {
  qc.removeQueries({ queryKey: keys.detail(album.id), exact: true });
  qc.setQueriesData({ queryKey: keys.all }, (data: unknown) => {
    if (!Array.isArray(data)) return data;
    return (data as Partial<Album & Photo>[]).filter((x) => x?.id !== album.id && x?.albumId !== album.id);
  });
  qc.invalidateQueries({ queryKey: keys.all });
  const urls = [`/api/albums/${pathId(album.id)}`, album.coverUrl, ...album.photos.flatMap((p) => [p.thumbUrl, p.mediumUrl, p.displayUrl])];
  void forgetOfflineCopies(urls.filter((u): u is string => Boolean(u)));
}

/* ───────── Photo mutations ───────── */

type PhotoPatch = Partial<Pick<Photo, 'caption' | 'favorite'>>;

/** Optimistic caption / favourite change for a single photo. */
export function useUpdatePhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ photo, patch }: { photo: Photo; patch: PhotoPatch }) => api.patch<Photo>(`/api/photos/${pathId(photo.id)}`, patch),
    onMutate: async ({ photo, patch }) => {
      await qc.cancelQueries({ queryKey: keys.all });
      const previous: PhotoPatch = {};
      if (patch.caption !== undefined) previous.caption = photo.caption;
      if (patch.favorite !== undefined) previous.favorite = photo.favorite;
      patchPhotoInCache(qc, photo, (p) => ({ ...p, ...patch }));
      return { previous };
    },
    onError: (err, { photo }, ctx) => {
      if (ctx) patchPhotoInCache(qc, photo, (p) => ({ ...p, ...ctx.previous }));
      toastError(err);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}

export interface BulkResult {
  ok: number;
  failed: number;
  firstError: unknown;
}

async function settleAll(tasks: Promise<unknown>[]): Promise<BulkResult> {
  const results = await Promise.allSettled(tasks);
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  return { ok: results.length - rejected.length, failed: rejected.length, firstError: rejected[0]?.reason };
}

/** Favourite / unfavourite several photos at once (optimistic). */
export function useBulkFavourite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ photos, favorite }: { photos: Photo[]; favorite: boolean }) => settleAll(photos.map((p) => api.patch<Photo>(`/api/photos/${pathId(p.id)}`, { favorite }))),
    onMutate: async ({ photos, favorite }) => {
      await qc.cancelQueries({ queryKey: keys.all });
      for (const p of photos) patchPhotoInCache(qc, p, (x) => ({ ...x, favorite }));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}

/** Delete one or more photos from an album (removed from view immediately). */
export function useDeletePhotos() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ids }: { albumId: ID; ids: ID[] }) => settleAll(ids.map((id) => api.delete(`/api/photos/${pathId(id)}`))),
    onMutate: async ({ albumId, ids }) => {
      await qc.cancelQueries({ queryKey: keys.all });
      removePhotosFromCache(qc, albumId, ids);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}

/** Move photos into another album. */
export function useMovePhotos() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, toAlbumId }: { fromAlbumId: ID; ids: ID[]; toAlbumId: ID }) => settleAll(ids.map((id) => api.patch<Photo>(`/api/photos/${pathId(id)}`, { albumId: toAlbumId }))),
    onMutate: async ({ fromAlbumId, ids }) => {
      await qc.cancelQueries({ queryKey: keys.all });
      removePhotosFromCache(qc, fromAlbumId, ids);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}

/* ───────── Album mutations ───────── */

/** Point a calendar event at an album (or clear it). Never throws — the album itself is what matters. */
async function linkEvent(eventId: ID, albumId: ID | null): Promise<void> {
  try {
    await api.patch<CalendarEvent>(`/api/events/${pathId(eventId)}`, { albumId });
  } catch {
    /* The event may be read-only or gone; the album still remembers its event. */
  }
}

/** Take this album off an event, leaving another album's link alone. Never throws. */
async function unlinkEvent(eventId: ID, albumId: ID): Promise<void> {
  try {
    const event = await api.get<CalendarEvent>(`/api/events/${pathId(eventId)}`);
    if (event.albumId === albumId) await linkEvent(eventId, null);
  } catch {
    /* Gone, or not to be read. */
  }
}

export function useCreateAlbum() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: AlbumInput) => {
      const album = await api.post<Album>('/api/albums', input);
      // Events are read by the whole family, so a private album is never named on one.
      if (album.eventId && !(album.private ?? input.private)) await linkEvent(album.eventId, album.id);
      return album;
    },
    onSuccess: (album) => {
      qc.setQueryData<Album[]>(keys.list, (list) => (list && !list.some((a) => a.id === album.id) ? [album, ...list] : list));
      qc.invalidateQueries({ queryKey: keys.all });
      if (album.eventId) qc.invalidateQueries({ queryKey: ['events'] });
    },
  });
}

export function useUpdateAlbum() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ album, patch }: { album: Album; patch: Partial<AlbumInput> }) => {
      const updated = await api.patch<Album>(`/api/albums/${pathId(album.id)}`, patch);
      const moved = patch.eventId !== undefined && patch.eventId !== album.eventId;
      const eventId = updated.eventId;
      // Events are read by the whole family, so a private album is never named on one. The answer says how the
      // album is now, which may have been changed on another screen.
      if (updated.private) {
        for (const id of new Set([album.eventId, eventId])) if (id) await unlinkEvent(id, album.id);
      } else if (moved || album.private) {
        if (moved && album.eventId) await unlinkEvent(album.eventId, album.id);
        if (eventId) await linkEvent(eventId, album.id);
      }
      return updated;
    },
    onSuccess: (_updated, { album, patch }) => {
      qc.invalidateQueries({ queryKey: keys.all });
      if ((patch.eventId !== undefined && patch.eventId !== album.eventId) || patch.private !== undefined) qc.invalidateQueries({ queryKey: ['events'] });
    },
  });
}

export function useDeleteAlbum() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (album: Album) => {
      await api.delete(`/api/albums/${pathId(album.id)}`);
      if (album.eventId) await unlinkEvent(album.eventId, album.id);
    },
    onSuccess: (_r, album) => {
      qc.setQueryData<Album[]>(keys.list, (list) => list?.filter((a) => a.id !== album.id));
      qc.removeQueries({ queryKey: keys.detail(album.id) });
      qc.invalidateQueries({ queryKey: keys.list });
      qc.invalidateQueries({ queryKey: keys.memories });
      if (album.eventId) qc.invalidateQueries({ queryKey: ['events'] });
    },
  });
}

/** A human summary for a bulk action that partly failed. */
export function bulkFailureMessage(r: BulkResult, noun = 'photo'): string {
  const reason = r.firstError instanceof Error ? ` (${r.firstError.message})` : '';
  return `${r.failed} ${noun}${r.failed === 1 ? '' : 's'} couldn't be changed${reason}`;
}
