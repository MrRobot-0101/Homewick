/** Which photo comes next in the slideshow, and which size of it to load. */
import type { Photo } from '@homewick/shared';

/**
 * The next photo: the first in the list that has not been up yet in this round. Once they all have, a new round
 * starts (`restart`). Going by what has been shown, not by position, means a new list (photos added, removed or
 * drawn again) never brings a photo back before the others have had their turn.
 */
export function nextPhoto<T extends { id: string }>(list: readonly T[], shown: ReadonlySet<string>, lastId: string | null): { photo: T; restart: boolean } | null {
  const fresh = list.find((p) => !shown.has(p.id));
  if (fresh) return { photo: fresh, restart: false };
  const again = list.find((p) => p.id !== lastId) ?? list[0];
  return again ? { photo: again, restart: true } : null;
}

/** Longest edge of the medium copy (the server's MEDIUM_MAX). */
const MEDIUM_EDGE = 1280;

/**
 * The smallest copy that is still sharp in a frame of `width` × `height` screen pixels. `contain`: the whole photo is
 * shown inside the frame; otherwise it fills the frame and is cropped.
 */
export function photoSource(photo: Pick<Photo, 'width' | 'height' | 'mediumUrl' | 'displayUrl'>, frame: { width: number; height: number }, contain: boolean): string {
  const { width: w, height: h } = photo;
  if (!photo.mediumUrl || !(w > 0 && h > 0 && frame.width > 0 && frame.height > 0)) return photo.displayUrl;
  if (Math.max(w, h) <= MEDIUM_EDGE) return photo.displayUrl; // already that small
  const scale = (contain ? Math.min : Math.max)(frame.width / w, frame.height / h);
  return Math.max(w, h) * scale <= MEDIUM_EDGE ? photo.mediumUrl : photo.displayUrl;
}
