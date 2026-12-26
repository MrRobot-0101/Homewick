import type { ReactNode } from 'react';
import { ChevronRight, ImageIcon, Plus } from 'lucide-react';
import type { Album, ID, Photo } from '@homewick/shared';
import { Button, LoadingBlock, Modal } from '../../ui';
import { useAlbums, useHideRights } from './data';
import { albumDateShort, albumYear, photoCountLabel } from './format';
import { readFailed } from '../../lib/api';

/** Sheet for choosing an album (moving photos, or receiving shared ones). */
export function AlbumPicker({
  open,
  onClose,
  title,
  intro,
  excludeId,
  from,
  onPick,
  onNew,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** Optional content above the list (e.g. a preview of what is being added). */
  intro?: ReactNode;
  excludeId?: ID;
  /** When photos are being moved: the album they are in, so that only albums they may go to are offered. */
  from?: { album: Album; photos: Photo[] };
  /** `photos` are the ones being moved that may go into the chosen album; `stay` counts the rest. */
  onPick: (album: Album, photos: Photo[], stay: number) => void;
  onNew?: () => void;
}) {
  const q = useAlbums();
  const mayHide = useHideRights();
  const all = (q.data ?? []).filter((a) => a.id !== excludeId);
  const moving = from?.photos ?? [];
  const forPrivate = from ? moving.filter((p) => mayHide(from.album, p)) : moving;
  const stay = moving.length - forPrivate.length;
  const noPrivate = stay > 0 && forPrivate.length === 0;
  const albums = noPrivate ? all.filter((a) => !a.private) : all;
  // With the album's maker gone, an admin stands in for them.
  const maker = from && !from.album.private && !from.album.createdBy ? 'an admin' : 'who made the album';
  const rule = (what: string) => `Only the person who added ${what}, or ${maker}, can move it to a private album.`;

  return (
    <Modal open={open} onClose={onClose} title={title}>
      {intro}
      {stay > 0 && all.some((a) => a.private) && (
        <p className="muted">
          {noPrivate
            ? `Private albums aren't shown. ${rule(moving.length === 1 ? 'this photo' : 'a photo')}`
            : `${stay} of these photos can't go into a private album, and would stay here. ${rule('a photo')}`}
        </p>
      )}
      <div className="ph-picker">
        {onNew && (
          <button type="button" className="ph-picker__row ph-picker__row--new" onClick={onNew}>
            <span className="ph-picker__thumb ph-picker__thumb--new">
              <Plus size={22} />
            </span>
            <span className="ph-picker__text">
              <strong>New album</strong>
            </span>
            <ChevronRight size={18} className="ph-picker__chev" />
          </button>
        )}
        {q.isLoading && <LoadingBlock label="Finding your albums…" />}
        {readFailed(q) && (
          <div className="ph-picker__note">
            <p className="muted">Couldn't load your albums.</p>
            <Button size="sm" onClick={() => q.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {q.isSuccess && all.length === 0 && <p className="ph-picker__note muted">{excludeId ? 'There are no other albums yet.' : 'There are no albums yet.'}</p>}
        {albums.map((a) => (
          <button key={a.id} type="button" className="ph-picker__row" onClick={() => onPick(a, a.private ? forPrivate : moving, a.private ? stay : 0)}>
            <span className="ph-picker__thumb">{a.coverUrl ? <img src={a.coverUrl} alt="" loading="lazy" draggable={false} /> : <ImageIcon size={20} />}</span>
            <span className="ph-picker__text">
              <strong>{a.title}</strong>
              <span className="muted">
                {[albumDateShort(a) ? `${albumDateShort(a)} ${albumYear(a)}` : null, photoCountLabel(a.photoCount)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <ChevronRight size={18} className="ph-picker__chev" />
          </button>
        ))}
      </div>
    </Modal>
  );
}
