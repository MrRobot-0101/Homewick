import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link, useLocation, useMatch, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { CalendarDays, CheckSquare, ChevronLeft, FolderInput, Heart, HeartOff, ImageIcon, ImagePlus, Images, ListChecks, Lock, Pencil, Trash2, UploadCloud, X } from 'lucide-react';
import type { Album, AlbumWithPhotos, CalendarEvent, ID, Photo } from '@homewick/shared';
import { api } from '../../lib/api';
import { Button, EmptyState, IconButton, LoadingBlock, Page, confirmDialog, toast, toastError } from '../../ui';
import { AlbumForm } from './AlbumForm';
import { AlbumPicker } from './AlbumPicker';
import { Lightbox } from './Lightbox';
import { Menu } from './Menu';
import { PhotoGrid } from './PhotoGrid';
import { UploadPanel } from './UploadPanel';
import { bulkFailureMessage, forgetAlbum, isAccessDenied, useAlbum, useBulkFavourite, useDeleteAlbum, useDeletePhotos, useMovePhotos, useRemoveRights, useUpdateAlbum } from './data';
import { albumDateLong, photoCountLabel, plural } from './format';
import { enqueueUploads } from './uploads';
import { pathId } from '../../lib/apiPath';

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

/** Full-window drop target: drag photos in from the desktop to add them to this album. */
function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean): boolean {
  const [over, setOver] = useState(false);
  const handler = useRef(onFiles);
  handler.current = onFiles;

  useEffect(() => {
    if (!enabled) return;
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const overHandler = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      handler.current(Array.from(e.dataTransfer?.files ?? []));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', overHandler);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', overHandler);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      setOver(false);
    };
  }, [enabled]);

  return over;
}

/** The calendar event this album belongs to, if it can still be found. */
function LinkedEvent({ eventId }: { eventId: ID }) {
  const q = useQuery({ queryKey: ['events', 'one', eventId], queryFn: () => api.get<CalendarEvent>(`/api/events/${pathId(eventId)}`), retry: false, staleTime: 5 * 60_000 });
  if (!q.data) return null;
  return (
    <span className="ph-album__event">
      <CalendarDays size={15} />
      From the calendar: {q.data.title}
    </span>
  );
}

function SelectionBar({
  album,
  chosen,
  onDone,
  onSelectAll,
}: {
  album: AlbumWithPhotos;
  chosen: Photo[];
  onDone: () => void;
  onSelectAll: () => void;
}) {
  const favourite = useBulkFavourite();
  const remove = useDeletePhotos();
  const move = useMovePhotos();
  const updateAlbum = useUpdateAlbum();
  const [picking, setPicking] = useState(false);
  const n = chosen.length;
  const none = n === 0;
  const rights = useRemoveRights();
  // Children can delete or move only the photos they added.
  const mayRemove = chosen.every(rights.photo);
  const removeNote = mayRemove ? '' : ' (only a grown-up can, for photos other people added)';
  const allFavourite = n > 0 && chosen.every((p) => p.favorite);
  const ids = chosen.map((p) => p.id);

  const onFavourite = () => {
    const next = !allFavourite;
    favourite
      .mutateAsync({ photos: chosen, favorite: next })
      .then((r) => {
        if (r.failed) toast(bulkFailureMessage(r), 'error');
        else toast(next ? `${plural(n, 'photo')} will show on the wall display` : `${plural(n, 'photo')} taken off the wall display`, 'success');
      })
      .catch(toastError);
    onDone();
  };

  const onDelete = async () => {
    const ok = await confirmDialog({
      title: n === 1 ? 'Delete this photo?' : `Delete ${n} photos?`,
      body: n === 1 ? 'Removed for everyone. It can be restored from Recently deleted.' : 'Removed for everyone. They can be restored from Recently deleted.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    remove
      .mutateAsync({ albumId: album.id, ids })
      .then((r) => (r.failed ? toast(bulkFailureMessage(r), 'error') : toast(`${plural(n, 'photo')} deleted`)))
      .catch(toastError);
    onDone();
  };

  const onMove = (target: Album, going: Photo[], stay: number) => {
    setPicking(false);
    const stayed = stay ? `. ${plural(stay, 'photo')} stayed here` : '';
    move
      .mutateAsync({ fromAlbumId: album.id, ids: going.map((p) => p.id), toAlbumId: target.id })
      .then((r) => (r.failed ? toast(bulkFailureMessage(r) + stayed, 'error') : toast(`${plural(going.length, 'photo')} moved to ${target.title}${stayed}`, 'success')))
      .catch(toastError);
    onDone();
  };

  const onCover = () => {
    updateAlbum
      .mutateAsync({ album, patch: { coverPhotoId: chosen[0].id } })
      .then(() => toast('Album cover updated', 'success'))
      .catch(toastError);
    onDone();
  };

  return (
    <div className="ph-select" role="toolbar" aria-label="Selected photos">
      <IconButton label="Done selecting" onClick={onDone}>
        <X size={22} />
      </IconButton>
      <strong className="ph-select__count" aria-live="polite">
        {none ? 'Select photos' : `${n} selected`}
      </strong>
      <IconButton label={allFavourite ? 'Take off the wall display' : 'Show on the wall display'} disabled={none} onClick={onFavourite}>
        {allFavourite ? <HeartOff size={21} /> : <Heart size={21} />}
      </IconButton>
      <IconButton label={`Move to another album${removeNote}`} disabled={none || !mayRemove} onClick={() => setPicking(true)}>
        <FolderInput size={21} />
      </IconButton>
      <IconButton label={`Delete${removeNote}`} disabled={none || !mayRemove} onClick={onDelete}>
        <Trash2 size={21} />
      </IconButton>
      <Menu
        label="More"
        items={[
          { label: 'Select all', icon: <CheckSquare size={18} />, onSelect: onSelectAll, disabled: n === album.photos.length },
          { label: 'Set as album cover', icon: <ImageIcon size={18} />, onSelect: onCover, disabled: n !== 1 || chosen[0]?.id === album.coverPhotoId },
        ]}
      />
      <AlbumPicker open={picking} onClose={() => setPicking(false)} title={`Move ${plural(n, 'photo')} to…`} excludeId={album.id} from={{ album, photos: chosen }} onPick={onMove} />
    </div>
  );
}

export function AlbumPage() {
  const { albumId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const match = useMatch('/photos/:albumId/p/:photoId');
  const photoId = match?.params.photoId;
  const qc = useQueryClient();
  // The album this page lost access to while it was open (made private on another screen, or deleted).
  const [lostId, setLostId] = useState<ID | null>(null);
  const q = useAlbum(lostId === albumId ? undefined : albumId);
  // A refetch that is refused keeps the last answer in the query: never show it.
  const denied = isAccessDenied(q.error);
  const album = denied ? undefined : q.data;
  const revoked = denied ? q.data : undefined;
  const lostAccess = lostId === albumId || Boolean(revoked);
  const deleteAlbum = useDeleteAlbum();
  const rights = useRemoveRights();

  const [editing, setEditing] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<ID>>(new Set());
  const lastToggled = useRef<ID | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const photos = useMemo(() => album?.photos ?? [], [album?.photos]);
  const chosen = useMemo(() => photos.filter((p) => selected.has(p.id)), [photos, selected]);
  const albumPath = `/photos/${albumId}`;
  const cameViaApp = Boolean((location.state as { lightbox?: boolean } | null)?.lightbox);

  /* ───────── Uploads ───────── */

  const addFiles = useCallback(
    (files: File[]) => {
      if (!albumId || !files.length) return;
      const accepted = enqueueUploads(albumId, files);
      if (accepted === 0) toast("Those don't look like photos", 'error');
      else if (accepted < files.length) toast(`${plural(files.length - accepted, 'file')} skipped — only photos can be added`);
    },
    [albumId],
  );
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = ''; // so the same photo can be picked again
  };
  const dropping = useFileDrop(addFiles, Boolean(album) && !photoId);

  /* ───────── Selection ───────── */

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
    lastToggled.current = null;
  }, []);

  const toggle = useCallback(
    (photo: Photo, range: boolean) => {
      const anchor = lastToggled.current; // read now — the updater below runs later
      setSelected((current) => {
        const next = new Set(current);
        if (range && anchor && anchor !== photo.id) {
          const a = photos.findIndex((p) => p.id === anchor);
          const b = photos.findIndex((p) => p.id === photo.id);
          if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(photos[i].id);
        } else if (next.has(photo.id)) next.delete(photo.id);
        else next.add(photo.id);
        return next;
      });
      lastToggled.current = photo.id;
    },
    [photos],
  );

  const startWith = useCallback((photo: Photo) => {
    setSelecting(true);
    setSelected(new Set([photo.id]));
    lastToggled.current = photo.id;
  }, []);

  // A different album starts with a clean slate.
  useEffect(() => stopSelecting(), [albumId, stopSelecting]);
  useEffect(() => setLostId(null), [albumId]);

  // Drop anything from the selection that has since been deleted or moved elsewhere.
  useEffect(() => {
    if (!selected.size) return;
    const live = new Set(photos.map((p) => p.id));
    if ([...selected].some((id) => !live.has(id))) setSelected(new Set([...selected].filter((id) => live.has(id))));
  }, [photos, selected]);

  // Esc leaves select mode.
  useEffect(() => {
    if (!selecting || photoId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.h-modal__backdrop')) stopSelecting();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selecting, photoId, stopSelecting]);

  /* ───────── Lightbox routing ───────── */

  const openPhoto = useCallback((photo: Photo) => navigate(`/photos/${photo.albumId}/p/${photo.id}`, { state: { lightbox: true } }), [navigate]);
  const goToPhoto = useCallback((id: ID) => navigate(`${albumPath}/p/${id}`, { replace: true, state: location.state }), [navigate, albumPath, location.state]);
  const closePhoto = useCallback(() => {
    // Opened from inside the app → the back button (and this) simply step back; a pasted link falls back to the album.
    if (cameViaApp) navigate(-1);
    else navigate(albumPath, { replace: true });
  }, [cameViaApp, navigate, albumPath]);

  const absent = Boolean(photoId && album && !photos.some((p) => p.id === photoId));
  // An album kept from an earlier look may not have a photo added since: the server is asked before it is given up on.
  const photoMissing = absent && !q.isFetching && (q.isFetchedAfterMount || q.isPaused);
  const askAgain = absent && !q.isFetching && !q.isFetchedAfterMount && !q.isPaused;
  const { refetch } = q;
  useEffect(() => {
    if (askAgain) void refetch();
  }, [askAgain, refetch]);
  useEffect(() => {
    if (photoMissing || (lostAccess && photoId)) navigate(albumPath, { replace: true });
  }, [photoMissing, lostAccess, photoId, navigate, albumPath]);

  // Access was lost while the album was open: forget everything this screen (and this device) had of it.
  useEffect(() => {
    if (!revoked) return;
    setLostId(albumId);
    stopSelecting();
    setEditing(false);
    forgetAlbum(qc, revoked);
  }, [revoked, albumId, qc, stopSelecting]);

  /* ───────── Album actions ───────── */

  const onDeleteAlbum = async () => {
    if (!album) return;
    const ok = await confirmDialog({
      title: `Delete “${album.title}”?`,
      body: album.photoCount > 0 ? `Deleted for everyone, with its ${plural(album.photoCount, 'photo')}. It can be restored from Recently deleted.` : 'Deleted for everyone. It can be restored from Recently deleted.',
      confirmLabel: 'Delete album',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteAlbum.mutateAsync(album);
      toast('Album deleted');
      navigate('/photos', { replace: true });
    } catch (err) {
      toastError(err);
    }
  };

  /* ───────── Render ───────── */

  const back = (
    <Link to="/photos" className="ph-back">
      <ChevronLeft size={18} />
      Albums
    </Link>
  );

  if (lostAccess) {
    return (
      <Page>
        {back}
        <EmptyState
          icon={<Images size={40} />}
          title="This album isn't available any more"
          body="It may have been deleted, or made private."
          action={<Button onClick={() => navigate('/photos')}>Back to albums</Button>}
        />
      </Page>
    );
  }
  if (q.isLoading) {
    return (
      <Page>
        {back}
        <LoadingBlock label="Opening album…" />
      </Page>
    );
  }
  if (!album) {
    const gone = denied;
    return (
      <Page>
        {back}
        <EmptyState
          icon={<Images size={40} />}
          title={gone ? "This album isn't here any more" : "Couldn't open this album"}
          body={gone ? 'It may have been deleted.' : q.error instanceof Error ? q.error.message : 'Something went wrong.'}
          action={gone ? <Button onClick={() => navigate('/photos')}>Back to albums</Button> : <Button onClick={() => q.refetch()}>Try again</Button>}
        />
      </Page>
    );
  }

  const dateLabel = albumDateLong(album);

  return (
    <Page className="ph-album">
      {back}
      <header className="h-page__header ph-album__header">
        <div className="h-page__titles">
          <h1>{album.title}</h1>
          <p className="muted">
            {album.private && (
              <>
                <span className="ph-private">
                  <Lock size={14} aria-hidden /> Private: only {album.ownerless ? 'admins' : 'you'} can see it
                </span>
                {' · '}
              </>
            )}
            {[dateLabel, photoCountLabel(photos.length)].filter(Boolean).join(' · ')}
          </p>
        </div>
      </header>

      {/* One row for the actions; in select mode the selection tools take its place (same height,
          so nothing jumps under a finger that is mid long-press) and it sticks while you scroll. */}
      <div className={clsx('ph-toolbar', selecting && 'is-selecting')}>
        {selecting ? (
          <SelectionBar album={album} chosen={chosen} onDone={stopSelecting} onSelectAll={() => setSelected(new Set(photos.map((p) => p.id)))} />
        ) : (
          <>
            <Button variant="primary" icon={<ImagePlus size={18} />} onClick={() => fileInput.current?.click()}>
              Add photos
            </Button>
            {photos.length > 0 && (
              <IconButton label="Select photos" onClick={() => setSelecting(true)}>
                <ListChecks size={22} />
              </IconButton>
            )}
            <Menu
              label="Album options"
              items={[
                { label: 'Edit album', icon: <Pencil size={18} />, onSelect: () => setEditing(true) },
                // A child can't delete a family album, only one of their own with only their photos in it.
                ...(rights.album(album, photos) ? [{ label: 'Delete album', icon: <Trash2 size={18} />, onSelect: onDeleteAlbum, danger: true }] : []),
              ]}
            />
          </>
        )}
      </div>

      {(album.description || album.eventId) && (
        <div className="ph-album__about">
          {album.description && <p>{album.description}</p>}
          {album.eventId && <LinkedEvent eventId={album.eventId} />}
        </div>
      )}

      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={onPick} />
      <UploadPanel albumId={album.id} />


      {photos.length === 0 ? (
        <EmptyState
          icon={<ImagePlus size={40} />}
          title="No photos in here yet"
          body={album.private ? `Only ${album.ownerless ? 'admins' : 'you'} will see them.` : 'Everyone in the family will see them.'}
          action={
            <Button variant="primary" icon={<ImagePlus size={18} />} onClick={() => fileInput.current?.click()}>
              Add photos
            </Button>
          }
        />
      ) : (
        <PhotoGrid photos={photos} coverPhotoId={album.coverPhotoId} selecting={selecting} selected={selected} onOpen={openPhoto} onToggle={toggle} onLongPress={startWith} />
      )}

      {dropping && (
        <div className="ph-drop" aria-hidden>
          <div className="ph-drop__card">
            <UploadCloud size={40} />
            <strong>Drop to add to {album.title}</strong>
          </div>
        </div>
      )}

      <AlbumForm open={editing} onClose={() => setEditing(false)} album={album} />

      {photoId && !absent && <Lightbox album={album} photoId={photoId} onClose={closePhoto} onGo={goToPhoto} />}
    </Page>
  );
}
