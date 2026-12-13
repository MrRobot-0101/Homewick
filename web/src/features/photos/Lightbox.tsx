import { useDemo } from '../demo';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Download, FolderInput, Heart, ImageIcon, Pencil, Trash2, X } from 'lucide-react';
import type { Album, AlbumWithPhotos, ID, Photo } from '@hearth/shared';
import { useMemberMap, useTimeFormatter } from '../../lib/hooks';
import { Avatar, IconButton, confirmDialog, toast, toastError } from '../../ui';
import { AlbumPicker } from './AlbumPicker';
import { Menu } from './Menu';
import { bulkFailureMessage, useDeletePhotos, useMovePhotos, useRemoveRights, useUpdateAlbum, useUpdatePhoto } from './data';
import { aspectOf, photoDay } from './format';

const MAX_ZOOM = 4;
const DOUBLE_TAP_ZOOM = 2.5;
type Direction = 'next' | 'prev' | null;
type Mode = 'none' | 'pending' | 'swipe-x' | 'swipe-y' | 'pan' | 'pinch';

interface Point {
  x: number;
  y: number;
}

/** True while one of the kit's modals (confirm, album picker…) is open on top of us. */
const modalOpen = () => Boolean(document.querySelector('.h-modal__backdrop'));

function Caption({ photo }: { photo: Photo }) {
  const update = useUpdatePhoto();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(photo.caption);

  const save = () => {
    const next = draft.trim();
    setEditing(false);
    if (next !== photo.caption) update.mutate({ photo, patch: { caption: next } });
  };

  if (editing) {
    return (
      <textarea
        className="ph-lb__caption-input"
        value={draft}
        autoFocus
        rows={2}
        maxLength={500}
        placeholder="Add a caption"
        aria-label="Caption"
        enterKeyHint="done"
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className={clsx('ph-lb__caption', !photo.caption && 'is-empty')}
      onClick={() => {
        setDraft(photo.caption);
        setEditing(true);
      }}
    >
      <span>{photo.caption || 'Add a caption'}</span>
      <Pencil size={15} aria-hidden />
      <span className="sr-only">Edit caption</span>
    </button>
  );
}

export function Lightbox({ album, photoId, onClose, onGo }: { album: AlbumWithPhotos; photoId: ID; onClose: () => void; onGo: (id: ID) => void }) {
  const demo = useDemo();
  const photos = album.photos;
  const index = photos.findIndex((p) => p.id === photoId);
  const photo: Photo | undefined = photos[index];
  const prev = index > 0 ? photos[index - 1] : undefined;
  const next = index >= 0 && index < photos.length - 1 ? photos[index + 1] : undefined;

  const members = useMemberMap();
  const fmtTime = useTimeFormatter();
  const updatePhoto = useUpdatePhoto();
  const updateAlbum = useUpdateAlbum();
  const deletePhotos = useDeletePhotos();
  const rights = useRemoveRights();
  const movePhotos = useMovePhotos();

  const [chrome, setChrome] = useState(true);
  const [direction, setDirection] = useState<Direction>(null);
  const [loadedId, setLoadedId] = useState<ID | null>(null);
  const [failedId, setFailedId] = useState<ID | null>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [moving, setMoving] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const view = useRef({ scale: 1, tx: 0, ty: 0 });
  const tapTimer = useRef(0);
  const gesture = useRef({
    pointers: new Map<number, Point>(),
    mode: 'none' as Mode,
    startX: 0,
    startY: 0,
    startTx: 0,
    startTy: 0,
    startTime: 0,
    startDist: 1,
    startScale: 1,
    anchor: { x: 0, y: 0 },
    moved: false,
    onPhoto: false,
    lastTap: 0,
    lastTapAt: { x: 0, y: 0 },
  });

  /* The box the photo occupies at 1× (contain-fit inside the stage). */
  const aspect = photo ? aspectOf(photo) : 1;
  const fitW = Math.min(stage.w, stage.h * aspect);
  const fitH = aspect > 0 ? fitW / aspect : 0;
  const box = useRef({ stageW: 0, stageH: 0, fitW: 0, fitH: 0 });
  box.current = { stageW: stage.w, stageH: stage.h, fitW, fitH };

  /* ───────── Transform helpers (imperative, so dragging never re-renders) ───────── */

  const apply = useCallback((settle = false) => {
    const el = frameRef.current;
    if (!el) return;
    el.classList.toggle('is-settling', settle);
    const { scale, tx, ty } = view.current;
    el.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    rootRef.current?.classList.toggle('is-zoomed', scale > 1);
  }, []);

  const setDim = (v: number) => rootRef.current?.style.setProperty('--ph-lb-dim', String(v));

  const clampPan = () => {
    const v = view.current;
    const b = box.current;
    const maxX = Math.max(0, (b.fitW * v.scale - b.stageW) / 2);
    const maxY = Math.max(0, (b.fitH * v.scale - b.stageH) / 2);
    v.tx = Math.min(maxX, Math.max(-maxX, v.tx));
    v.ty = Math.min(maxY, Math.max(-maxY, v.ty));
  };

  /** Position relative to the centre of the stage. */
  const rel = (clientX: number, clientY: number): Point => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) };
  };

  const zoomTo = useCallback(
    (scale: number, at: Point, settle = false) => {
      const v = view.current;
      const s = Math.min(MAX_ZOOM, Math.max(1, scale));
      const qx = (at.x - v.tx) / v.scale;
      const qy = (at.y - v.ty) / v.scale;
      v.scale = s;
      v.tx = s === 1 ? 0 : at.x - s * qx;
      v.ty = s === 1 ? 0 : at.y - s * qy;
      clampPan();
      apply(settle);
    },
    [apply],
  );

  const go = useCallback(
    (target: Photo | undefined, dir: Direction) => {
      if (!target) return;
      view.current = { scale: 1, tx: 0, ty: 0 };
      rootRef.current?.classList.remove('is-zoomed');
      setDim(1);
      setDirection(dir);
      onGo(target.id);
    },
    [onGo],
  );

  /* ───────── Lifecycle ───────── */

  // Measure the stage.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Lock page scroll and take focus while open; hand focus back afterwards.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    rootRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      window.clearTimeout(tapTimer.current);
      before?.focus?.();
    };
  }, []);

  // Keyboard: arrows to move, Esc to close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modalOpen()) return;
      const typing = (e.target as HTMLElement | null)?.matches?.('input, textarea, select') ?? false;
      if (typing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        go(next, 'next');
      } else if (e.key === 'ArrowLeft') {
        go(prev, 'prev');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [go, next, prev, onClose]);

  // Wheel / trackpad pinch to zoom (needs a non-passive listener to stop the page zooming).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomTo(view.current.scale * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0022)), rel(e.clientX, e.clientY));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomTo]);

  // Warm the cache for the photos either side.
  useEffect(() => {
    const warm = [prev, next].filter((p): p is Photo => Boolean(p)).map((p) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = p.displayUrl;
      return img;
    });
    return () => warm.forEach((img) => (img.src = ''));
  }, [prev?.id, next?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep a zoomed photo inside its bounds when the window changes size.
  useEffect(() => {
    clampPan();
    apply();
  }, [stage.w, stage.h, apply]);

  /* ───────── Gestures ───────── */

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const g = gesture.current;
    const v = view.current;
    e.currentTarget.setPointerCapture(e.pointerId);
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    frameRef.current?.classList.remove('is-settling');

    if (g.pointers.size === 2) {
      const [a, b] = [...g.pointers.values()];
      const mid = rel((a.x + b.x) / 2, (a.y + b.y) / 2);
      if (v.scale === 1) {
        // Abandon any swipe that had started with the first finger.
        v.tx = 0;
        v.ty = 0;
        setDim(1);
      }
      g.mode = 'pinch';
      g.moved = true;
      g.startDist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      g.startScale = v.scale;
      g.anchor = { x: (mid.x - v.tx) / v.scale, y: (mid.y - v.ty) / v.scale };
    } else if (g.pointers.size === 1) {
      g.mode = v.scale > 1 ? 'pan' : 'pending';
      g.startX = e.clientX;
      g.startY = e.clientY;
      g.startTx = v.tx;
      g.startTy = v.ty;
      g.startTime = e.timeStamp;
      g.moved = false;
      g.onPhoto = Boolean(frameRef.current?.contains(e.target as Node));
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    const v = view.current;
    if (!g.pointers.has(e.pointerId)) return;
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (g.mode === 'pinch') {
      if (g.pointers.size < 2) return;
      const [a, b] = [...g.pointers.values()];
      const mid = rel((a.x + b.x) / 2, (a.y + b.y) / 2);
      const s = Math.min(MAX_ZOOM, Math.max(1, (g.startScale * Math.hypot(a.x - b.x, a.y - b.y)) / g.startDist));
      v.scale = s;
      v.tx = mid.x - s * g.anchor.x;
      v.ty = mid.y - s * g.anchor.y;
      clampPan();
      apply();
      return;
    }

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (g.mode === 'pending') {
      if (Math.hypot(dx, dy) < 8) return;
      g.moved = true;
      g.mode = Math.abs(dx) > Math.abs(dy) ? 'swipe-x' : dy > 0 ? 'swipe-y' : 'none';
    }
    if (g.mode === 'pan') {
      if (Math.hypot(dx, dy) > 4) g.moved = true;
      v.tx = g.startTx + dx;
      v.ty = g.startTy + dy;
      clampPan();
      apply();
    } else if (g.mode === 'swipe-x') {
      const atEnd = (dx > 0 && !prev) || (dx < 0 && !next);
      v.tx = atEnd ? dx * 0.25 : dx;
      apply();
    } else if (g.mode === 'swipe-y') {
      v.ty = Math.max(0, dy);
      apply();
      setDim(1 - Math.min(0.75, v.ty / 380));
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    const v = view.current;
    if (!g.pointers.has(e.pointerId)) return;
    g.pointers.delete(e.pointerId);
    const cancelled = e.type === 'pointercancel';

    if (g.mode === 'pinch') {
      const [left] = [...g.pointers.values()];
      if (left) {
        // One finger still down: carry on as a pan.
        g.mode = v.scale > 1 ? 'pan' : 'none';
        g.startX = left.x;
        g.startY = left.y;
        g.startTx = v.tx;
        g.startTy = v.ty;
      } else {
        g.mode = 'none';
      }
      if (v.scale < 1.06) zoomTo(1, { x: 0, y: 0 }, true);
      return;
    }
    if (g.pointers.size > 0) return;

    const mode = g.mode;
    g.mode = 'none';
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    const dt = Math.max(1, e.timeStamp - g.startTime);

    if (mode === 'swipe-x') {
      const flick = Math.abs(dx) > 28 && Math.abs(dx) / dt > 0.45;
      if (!cancelled && next && (dx < -72 || (flick && dx < 0))) go(next, 'next');
      else if (!cancelled && prev && (dx > 72 || (flick && dx > 0))) go(prev, 'prev');
      else {
        v.tx = 0;
        apply(true);
      }
      return;
    }
    if (mode === 'swipe-y') {
      if (!cancelled && (dy > 110 || (dy > 44 && dy / dt > 0.55))) {
        onClose();
      } else {
        v.ty = 0;
        apply(true);
        setDim(1);
      }
      return;
    }
    if (cancelled || g.moved) return;

    // A tap. Two in quick succession zoom; a single one shows/hides the controls.
    const at = rel(e.clientX, e.clientY);
    const double = e.timeStamp - g.lastTap < 300 && Math.hypot(at.x - g.lastTapAt.x, at.y - g.lastTapAt.y) < 40;
    window.clearTimeout(tapTimer.current);
    if (double) {
      g.lastTap = 0;
      if (g.onPhoto || v.scale > 1) zoomTo(v.scale > 1 ? 1 : DOUBLE_TAP_ZOOM, at, true);
      return;
    }
    g.lastTap = e.timeStamp;
    g.lastTapAt = at;
    if (e.pointerType === 'mouse') {
      if (!g.onPhoto) onClose(); // clicking the surround closes, like any dialog
      return;
    }
    tapTimer.current = window.setTimeout(() => setChrome((c) => !c), 280);
  };

  /* ───────── Actions ───────── */

  if (!photo) return null;

  const leaveCurrent = () => {
    if (next) go(next, 'next');
    else if (prev) go(prev, 'prev');
    else onClose();
  };

  const toggleFavourite = () => updatePhoto.mutate({ photo, patch: { favorite: !photo.favorite } });

  const setAsCover = () =>
    updateAlbum
      .mutateAsync({ album, patch: { coverPhotoId: photo.id } })
      .then(() => toast('Album cover updated', 'success'))
      .catch(toastError);

  const remove = async () => {
    const ok = await confirmDialog({ title: 'Delete this photo?', body: 'Removed for everyone. It can be restored from Recently deleted.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    leaveCurrent();
    deletePhotos
      .mutateAsync({ albumId: album.id, ids: [photo.id] })
      .then((r) => (r.failed ? toast(bulkFailureMessage(r), 'error') : toast('Photo deleted')))
      .catch(toastError);
  };

  const moveTo = (target: Album) => {
    setMoving(false);
    leaveCurrent();
    movePhotos
      .mutateAsync({ fromAlbumId: album.id, ids: [photo.id], toAlbumId: target.id })
      .then((r) => (r.failed ? toast(bulkFailureMessage(r), 'error') : toast(`Moved to ${target.title}`, 'success')))
      .catch(toastError);
  };

  const uploader = photo.uploadedBy ? members.get(photo.uploadedBy) : undefined;
  const taken = photo.takenAt ? `Taken ${photoDay(photo.takenAt)}, ${fmtTime(photo.takenAt)}` : `Added ${photoDay(photo.createdAt) ?? 'recently'}`;
  const isCover = album.coverPhotoId === photo.id;

  return createPortal(
    <div className={clsx('ph-lb', 'theme-dark', !chrome && 'is-bare')} role="dialog" aria-modal="true" aria-label={`Photo ${index + 1} of ${photos.length} in ${album.title}`} tabIndex={-1} ref={rootRef}>
      <div className="ph-lb__backdrop" onClick={onClose} />

      <div className="ph-lb__stage" ref={stageRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <div key={photo.id} className={clsx('ph-lb__slide', direction && `ph-lb__slide--${direction}`)}>
          <div className="ph-lb__frame" ref={frameRef} style={{ width: fitW, height: fitH }}>
            {/* Blurred thumbnail until the full image arrives; shown sharp if it never does (offline). */}
            <img className={clsx('ph-lb__thumb', failedId === photo.id && 'is-fallback')} src={photo.thumbUrl} alt="" draggable={false} />
            <img
              className={clsx('ph-lb__img', loadedId === photo.id && 'is-loaded')}
              src={photo.displayUrl}
              alt={photo.caption || 'Photo'}
              draggable={false}
              decoding="async"
              onLoad={() => setLoadedId(photo.id)}
              onError={() => setFailedId(photo.id)}
            />
          </div>
        </div>
      </div>

      {prev && (
        <IconButton label="Previous photo" variant="solid" className="ph-lb__nav ph-lb__nav--prev" onClick={() => go(prev, 'prev')}>
          <ChevronLeft size={24} />
        </IconButton>
      )}
      {next && (
        <IconButton label="Next photo" variant="solid" className="ph-lb__nav ph-lb__nav--next" onClick={() => go(next, 'next')}>
          <ChevronRight size={24} />
        </IconButton>
      )}

      <header className="ph-lb__top">
        <IconButton label="Close" onClick={onClose}>
          <X size={24} />
        </IconButton>
        <div className="ph-lb__where">
          <strong>{album.title}</strong>
          <span className="tabular">
            {index + 1} of {photos.length}
          </span>
        </div>
        {!demo && <a className="h-iconbtn h-iconbtn--ghost h-iconbtn--md" href={`${photo.originalUrl}${photo.originalUrl.includes('?') ? '&' : '?'}download=1`} download aria-label="Download original" title="Download original">
          <Download size={21} />
        </a>}
        {!demo && rights.photo(photo) && (
          <IconButton label="Delete photo" onClick={remove}>
            <Trash2 size={21} />
          </IconButton>
        )}
        {!demo && <Menu
          label="More"
          items={[
            { label: isCover ? 'This is the album cover' : 'Set as album cover', icon: <ImageIcon size={18} />, onSelect: setAsCover, disabled: isCover },
            ...(rights.photo(photo) ? [{ label: 'Move to another album', icon: <FolderInput size={18} />, onSelect: () => setMoving(true) }] : []),
          ]}
        />}
      </header>

      <footer className="ph-lb__bottom">
        {demo ? <span>{photo.caption}</span> : <Caption key={photo.id} photo={photo} />}
        <div className="ph-lb__meta">
          <div className="ph-lb__facts">
            <span>{taken}</span>
            {uploader && (
              <span className="ph-lb__by">
                <Avatar member={uploader} size={22} />
                {uploader.name}
              </span>
            )}
          </div>
          <button disabled={demo} type="button" className={clsx('ph-lb__fav', 'demo-locked', photo.favorite && 'is-on')} aria-pressed={photo.favorite} title="Favourites show on the wall display" onClick={toggleFavourite}>
            <Heart size={18} fill={photo.favorite ? 'currentColor' : 'none'} />
            <span>{photo.favorite ? 'On the wall display' : 'Show on the wall display'}</span>
          </button>
        </div>
      </footer>

      <AlbumPicker open={moving} onClose={() => setMoving(false)} title="Move photo to…" excludeId={album.id} onPick={moveTo} />
    </div>,
    document.body,
  );
}
