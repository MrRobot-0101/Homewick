import { memo, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import clsx from 'clsx';
import { Check, Heart } from 'lucide-react';
import type { ID, Photo } from '@homewick/shared';
import { aspectOf } from './format';

const GAP = 4;
const LONG_PRESS_MS = 450;

interface Row {
  height: number;
  items: { photo: Photo; width: number }[];
}

/**
 * Justified layout: fill each row to the full width at roughly the target
 * height, keeping every photo's own aspect ratio (so nothing shifts as
 * thumbnails load).
 */
function buildRows(photos: Photo[], width: number): Row[] {
  if (width <= 0) return [];
  const target = width < 520 ? 118 : width < 900 ? 160 : 200;
  const rows: Row[] = [];
  let current: { photo: Photo; aspect: number }[] = [];
  let aspectSum = 0;

  const flush = (last: boolean) => {
    if (!current.length) return;
    const gaps = GAP * (current.length - 1);
    let height = (width - gaps) / aspectSum;
    // A short final row keeps the target height rather than blowing up to fill the width.
    if (last && height > target * 1.25) height = target;
    rows.push({ height, items: current.map(({ photo, aspect }) => ({ photo, width: height * aspect })) });
    current = [];
    aspectSum = 0;
  };

  for (const photo of photos) {
    // Clamp extreme panoramas / tall strips so one photo can't wreck a row; the tile crops the rest.
    const aspect = Math.min(2.6, Math.max(0.55, aspectOf(photo)));
    current.push({ photo, aspect });
    aspectSum += aspect;
    const gaps = GAP * (current.length - 1);
    if (aspectSum * target + gaps >= width) flush(false);
  }
  flush(true);
  return rows;
}

interface TileProps {
  photo: Photo;
  width: number;
  height: number;
  selecting: boolean;
  selected: boolean;
  isCover: boolean;
  onOpen: (photo: Photo) => void;
  onToggle: (photo: Photo, range: boolean) => void;
  onLongPress: (photo: Photo) => void;
}

const Tile = memo(function Tile({ photo, width, height, selecting, selected, isCover, onOpen, onToggle, onLongPress }: TileProps) {
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);

  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    cancelPress();
    if (e.pointerType === 'mouse' || selecting) {
      press.current = null;
      return;
    }
    const state = { x: e.clientX, y: e.clientY, fired: false, timer: 0 };
    state.timer = window.setTimeout(() => {
      state.fired = true;
      navigator.vibrate?.(12);
      onLongPress(photo);
    }, LONG_PRESS_MS);
    press.current = state;
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) cancelPress();
  };
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    // The click that ends a long-press has already done its job.
    if (press.current?.fired) {
      press.current = null;
      return;
    }
    if (selecting) onToggle(photo, e.shiftKey);
    else onOpen(photo);
  };

  return (
    <button
      type="button"
      className={clsx('ph-tile', selecting && 'is-selecting', selected && 'is-selected')}
      style={{ width, height }}
      aria-label={`${photo.caption || 'Photo'}${isCover && !selecting ? ' (Cover)' : ''}`}
      aria-pressed={selecting ? selected : undefined}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={cancelPress}
      onPointerCancel={cancelPress}
      onPointerLeave={cancelPress}
      onContextMenu={(e) => {
        // Long-press on Android would otherwise pop up the browser's image menu.
        if (press.current) e.preventDefault();
      }}
    >
      <img src={photo.thumbUrl} alt="" width={photo.width || undefined} height={photo.height || undefined} loading="lazy" decoding="async" draggable={false} />
      {photo.favorite && (
        <span className="ph-tile__badge" title="On the wall display">
          <Heart size={13} fill="currentColor" />
        </span>
      )}
      {isCover && !selecting && <span className="ph-tile__cover">Cover</span>}
      {selecting && <span className="ph-tile__check">{selected && <Check size={15} strokeWidth={3} />}</span>}
    </button>
  );
});

export function PhotoGrid({
  photos,
  coverPhotoId,
  selecting,
  selected,
  onOpen,
  onToggle,
  onLongPress,
}: {
  photos: Photo[];
  coverPhotoId: ID | null;
  selecting: boolean;
  selected: ReadonlySet<ID>;
  onOpen: (photo: Photo) => void;
  onToggle: (photo: Photo, range: boolean) => void;
  onLongPress: (photo: Photo) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rows = useMemo(() => buildRows(photos, width), [photos, width]);

  return (
    <div className="ph-grid" ref={ref} style={{ gap: GAP }}>
      {rows.map((row) => (
        <div key={row.items[0].photo.id} className="ph-grid__row" style={{ height: row.height, gap: GAP }}>
          {row.items.map(({ photo, width: w }) => (
            <Tile
              key={photo.id}
              photo={photo}
              width={w}
              height={row.height}
              selecting={selecting}
              selected={selected.has(photo.id)}
              isCover={coverPhotoId === photo.id}
              onOpen={onOpen}
              onToggle={onToggle}
              onLongPress={onLongPress}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
