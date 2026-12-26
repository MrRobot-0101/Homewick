/**
 * Offline copies of albums and photos that this person can no longer see (deleted, or made private by someone else)
 * are dropped as soon as a fresh answer from the server shows it, whether or not that album's page is open. The
 * service worker calls this before it keeps the answer, while the earlier copy is still there to compare with.
 * Kept free of worker globals so it can be tested on its own.
 */
import { isOwnRefusal } from './cachePolicy';

export interface KeptAnswers {
  keys(): Promise<readonly { url: string }[]>;
  match(url: string): Promise<Response | undefined>;
  delete(url: string): Promise<boolean>;
}

export interface KeptPhotos {
  delete(url: string): Promise<unknown>;
  clear(): Promise<unknown>;
}

interface Sizes {
  id: string;
  thumbUrl?: string;
  mediumUrl?: string;
  displayUrl?: string;
}

const LIST = '/api/albums';
const DETAIL = /^\/api\/albums\/([^/]+)$/;
/** Other answers that name photos. */
export const PHOTO_LISTS = ['/api/photos/memories', '/api/photos/slideshow'];

const read = async <T>(res: Response | undefined): Promise<T | null> => (res ? ((await res.clone().json().catch(() => null)) as T | null) : null);
const pathOf = (url: string) => new URL(url).pathname;

export async function reconcileAlbumCopies(url: string, response: Response, answers: KeptAnswers, photos: KeptPhotos): Promise<void> {
  const { origin, pathname } = new URL(url);
  const isDetail = DETAIL.test(pathname);
  const isPhotoList = PHOTO_LISTS.includes(pathname);
  if (pathname !== LIST && !isDetail && !isPhotoList) return;
  const refused = (response.status === 403 || response.status === 404) && (await isOwnRefusal(response));
  if (!refused && response.status !== 200) return;

  const dropSizes = (list: Sizes[]) =>
    Promise.all(list.flatMap((p) => [p.thumbUrl, p.mediumUrl, p.displayUrl]).map((u) => (u ? photos.delete(new URL(u, origin).href) : null)));

  if (isPhotoList) {
    // A photo no longer named here may be one this person can no longer see, and nothing else may say which album it was
    // in, so its copies go. They come back as viewed.
    const before = await read<Sizes[]>(await answers.match(url));
    const now = refused ? [] : await read<Sizes[]>(response);
    if (!Array.isArray(before) || !Array.isArray(now)) return;
    const here = new Set(now.map((p) => p.id));
    await dropSizes(before.filter((p) => !here.has(p.id)));
    return;
  }

  const kept = (await answers.keys()).map((k) => k.url);
  const at = (path: string) => kept.filter((k) => pathOf(k) === path);
  const forget = (urls: string[]) => Promise.all(urls.map((u) => answers.delete(u)));
  const photoLists = kept.filter((k) => PHOTO_LISTS.includes(pathOf(k)));

  if (refused) {
    // Which photos it held may not be known here (seen on Today, say), so every copy goes; they come back as viewed.
    await photos.clear();
    await forget([...at(pathname), ...photoLists]);
    return;
  }

  if (isDetail) {
    const now = await read<{ photos?: Sizes[] }>(response);
    const before = await read<{ photos?: Sizes[] }>(await answers.match(url));
    if (!now?.photos || !before?.photos) return;
    const here = new Set(now.photos.map((p) => p.id));
    const left = before.photos.filter((p) => !here.has(p.id));
    if (!left.length) return;
    await dropSizes(left);
    await forget(photoLists);
    return;
  }

  const list = await read<{ id: string; photoCount: number }[]>(response);
  if (!Array.isArray(list)) return;
  const now = new Map(list.map((a) => [a.id, a]));
  const known = new Set<string>();
  for (const copy of at(LIST)) for (const a of (await read<{ id: string }[]>(await answers.match(copy))) ?? []) known.add(a.id);
  for (const copy of photoLists) for (const p of (await read<{ albumId: string }[]>(await answers.match(copy))) ?? []) known.add(p.albumId);
  for (const k of kept) {
    const id = DETAIL.exec(pathOf(k))?.[1];
    if (id) known.add(id);
  }
  const gone = [...known].filter((id) => !now.has(id));
  if (gone.length) {
    await photos.clear();
    await forget([...photoLists, ...gone.flatMap((id) => at(`${LIST}/${id}`))]);
  }
  // Photos taken out of an album whose page was looked at before: which ones is not known, so that album's copies go.
  for (const [id, album] of now) {
    for (const k of at(`${LIST}/${id}`)) {
      const copy = await read<{ photos?: Sizes[] }>(await answers.match(k));
      if (!copy?.photos || copy.photos.length <= album.photoCount) continue;
      await dropSizes(copy.photos);
      await forget([k, ...photoLists]);
    }
  }
}
