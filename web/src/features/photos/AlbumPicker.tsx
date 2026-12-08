import type { ReactNode } from 'react';
import { ChevronRight, ImageIcon, Plus } from 'lucide-react';
import type { Album, ID } from '@hearth/shared';
import { Button, LoadingBlock, Modal } from '../../ui';
import { useAlbums } from './data';
import { albumDateShort, albumYear, photoCountLabel } from './format';

/** Sheet for choosing an album (moving photos, or receiving shared ones). */
export function AlbumPicker({
  open,
  onClose,
  title,
  intro,
  excludeId,
  onPick,
  onNew,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** Optional content above the list (e.g. a preview of what is being added). */
  intro?: ReactNode;
  excludeId?: ID;
  onPick: (album: Album) => void;
  onNew?: () => void;
}) {
  const q = useAlbums();
  const albums = (q.data ?? []).filter((a) => a.id !== excludeId);

  return (
    <Modal open={open} onClose={onClose} title={title}>
      {intro}
      <div className="ph-picker">
        {onNew && (
          <button type="button" className="ph-picker__row ph-picker__row--new" onClick={onNew}>
            <span className="ph-picker__thumb ph-picker__thumb--new">
              <Plus size={22} />
            </span>
            <span className="ph-picker__text">
              <strong>New album</strong>
              <span className="muted">Start a fresh one for these</span>
            </span>
            <ChevronRight size={18} className="ph-picker__chev" />
          </button>
        )}
        {q.isLoading && <LoadingBlock label="Finding your albums…" />}
        {q.isError && (
          <div className="ph-picker__note">
            <p className="muted">Couldn't load your albums.</p>
            <Button size="sm" onClick={() => q.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {q.isSuccess && albums.length === 0 && <p className="ph-picker__note muted">{excludeId ? 'There are no other albums yet.' : 'There are no albums yet.'}</p>}
        {albums.map((a) => (
          <button key={a.id} type="button" className="ph-picker__row" onClick={() => onPick(a)}>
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
